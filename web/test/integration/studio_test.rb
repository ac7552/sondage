require "test_helper"

# Sondage Studio (Stephen's response, Dec 2, 2026): the CLS adds a Speaker, buys and
# issues cassettes, schedules interviews (with emails), fills the metadata form and logs
# on to the interview; the Speaker records only with a cassette in hand, and when it's
# filed Sondage emails them and the Family Liaison and deletes the Speaker's details.
class StudioTest < ActionDispatch::IntegrationTest
  include ActionMailer::TestHelper

  setup do
    build_world
    @historian.update!(certification_number: "CLS-0007", certification_expires_on: 1.year.from_now.to_date, degrees: "PhD")
    CreditEntry.create!(user: @historian, amount: 2, kind: "grant", created_by: @admin)
    @cls = { "Authorization" => "Bearer #{ApiToken.issue!(@historian, client: 'test')}" }
  end

  def add_speaker
    post "/api/v1/speakers", headers: @cls, as: :json, params: { speaker: { name: "Eleanor Ruiz", email: "eleanor@test", given_name: "Eleanor", surname: "Ruiz", liaison_name: "Marco Ruiz", liaison_email: "marco@test" } }
    assert_response :created
    body = response.parsed_body
    post "/api/v1/pair", params: { code: body["setup_code"] }, as: :json
    [ Fellow.find(body.dig("speaker", "id")), { "Authorization" => "Bearer #{response.parsed_body['token']}" } ]
  end

  test "the CLS issues a cassette; the Speaker can see it in hand; any use costs it" do
    speaker, auth = add_speaker
    get "/api/v1/studio", headers: auth
    assert_equal [ "speaker", [] ], response.parsed_body.values_at("role", "cassettes_in_hand")

    post "/api/v1/cassettes", headers: @cls, as: :json, params: { speaker_id: speaker.id, kind: "season", episode: "formation" }
    assert_response :created
    assert_equal 1, response.parsed_body["cassettes_in_bank"]
    post "/api/v1/cassettes", headers: @cls, as: :json, params: { speaker_id: speaker.id, kind: "solo" }
    post "/api/v1/cassettes", headers: @cls, as: :json, params: { speaker_id: speaker.id, kind: "capsule" }
    assert_response :unprocessable_entity, "no cassettes left"

    get "/api/v1/studio", headers: auth
    hand = response.parsed_body["cassettes_in_hand"]
    assert_equal [ "Season · Formation, Sitting 01", "Solo addendum, Sitting 01" ], hand.map { |c| c["label"] }
    season = Cassette.find(hand.first["id"])
    assert_equal [ "PhD", "CLS-0007" ], season.values_at(:cls_degrees, :cls_certification_number), "the CLS's own details are filled in for them"

    post "/api/v1/cassettes/#{season.id}/started", headers: auth, as: :json
    assert_equal "recording", season.reload.status
    get "/api/v1/studio", headers: auth
    assert_equal 1, response.parsed_body["cassettes_in_hand"].size

    get "/api/v1/studio", headers: @cls
    body = response.parsed_body
    assert_equal [ "cls", 0, 1 ], [ body["role"], body["cassettes_in_bank"], body["speakers"].size ]
  end

  test "scheduling: up to six at a time, in a time zone; the Speaker is emailed at once, a day before and an hour before" do
    speaker, auth = add_speaker
    day = 3.days.from_now.to_date
    slots = (1..7).map { |i| { date: (day + i).iso8601, time: "10:00", time_zone: "America/New_York" } }
    post "/api/v1/appointments", headers: @cls, as: :json, params: { speaker_id: speaker.id, slots: }
    assert_response :unprocessable_entity
    assert_enqueued_emails 2 do
      post "/api/v1/appointments", headers: @cls, as: :json, params: { speaker_id: speaker.id, slots: slots.first(2) }
    end
    m = speaker.interviews.order(:scheduled_at).first
    assert_equal [ "America/New_York", 10 ], [ m.time_zone, m.scheduled_at.in_time_zone("America/New_York").hour ]
    get "/api/v1/studio", headers: auth
    assert_equal 2, response.parsed_body["appointments"].size

    mail = StudioMailer.appointment(m)
    assert_equal "Your interview with Historian on #{m.scheduled_at.in_time_zone('America/New_York').strftime('%B %-d')}", mail.subject
    assert_includes mail.text_part.body.to_s, "10:00 AM E"
    assert_includes mail.text_part.body.to_s, "remind you 24 hours and 1 hour before"

    assert_equal 0, Reminders.send_due!(now: m.scheduled_at - 30.hours)
    assert_equal 1, Reminders.send_due!(now: m.scheduled_at - 23.hours)
    assert_equal 0, Reminders.send_due!(now: m.scheduled_at - 22.hours), "each reminder goes once"
    assert_equal 1, Reminders.send_due!(now: m.scheduled_at - 50.minutes)
    assert_equal "Your interview is in 1 hour", ActionMailer::Base.deliveries.last.subject
    assert_includes ActionMailer::Base.deliveries.last.text_part.body.to_s, "Headphones are recommended"

    delete "/api/v1/appointments/#{m.id}", headers: @cls
    assert m.reload.cancelled_at
    post "/api/v1/appointments", headers: @cls, as: :json, params: { speaker_id: speaker.id, slots: [ { date: "2020-01-01", time: "10:00", time_zone: "America/New_York" } ] }
    assert_response :bad_request
  end

  test "metadata: one form per cassette with the technical manifest PDF; filed with the recording, then deleted from Sondage" do
    speaker, auth = add_speaker
    post "/api/v1/cassettes", headers: @cls, as: :json, params: { speaker_id: speaker.id, kind: "capsule" }
    c = Cassette.last
    pdf = "%PDF-1.4\n% test\n"
    patch "/api/v1/cassettes/#{c.id}/metadata", headers: @cls, as: :json, params: { metadata: { speaker_birthdate: "1941-03-02", speaker_location: "Boston, MA", speaker_biography: "Taught for forty years.", cls_name: "Historian", cls_certification_number: "CLS-0007", cls_certification_expires_on: 1.year.from_now.to_date, cls_degrees: "PhD" }, technical_manifest: { name: "manifest.pdf", base64: Base64.strict_encode64(pdf) } }
    assert_response :success
    assert response.parsed_body["complete"]
    patch "/api/v1/cassettes/#{c.id}/metadata", headers: @cls, as: :json, params: { metadata: { cls_degrees: "PhD" }, technical_manifest: { name: "x.pdf", base64: Base64.strict_encode64("not a pdf") } }
    assert_response :bad_request

    get "/api/v1/cassettes/#{c.id}/metadata", headers: auth
    assert_equal "Boston, MA", response.parsed_body.dig("fields", "speaker", "location_during_interview")
    get "/api/v1/cassettes/#{c.id}/technical_manifest", headers: auth
    assert_equal pdf, response.body

    other = User.create!(name: "Other CLS", email: "o@test", password: "pw-123456", role: "historian")
    get "/api/v1/cassettes/#{c.id}/metadata", headers: { "Authorization" => "Bearer #{ApiToken.issue!(other, client: 't')}" }
    assert_response :not_found

    post "/api/v1/cassettes/#{c.id}/started", headers: auth, as: :json
    post "/api/v1/cassettes/#{c.id}/filed", headers: auth, as: :json, params: { started_at: "2027-02-02T15:00:00Z", ended_at: "2027-02-02T15:47:00Z", ended_reason: "stopped_early" }
    assert_equal [ "filed", "stopped_early" ], c.reload.values_at(:status, :ended_reason)
    assert_nil c.speaker_biography
    assert_not c.technical_manifest.attached?
    mail = StudioMailer.filed(c, started_at: Time.iso8601("2027-02-02T15:00:00Z"), ended_at: Time.iso8601("2027-02-02T15:47:00Z"))
    assert_equal [ [ "eleanor@test" ], [ "marco@test" ], "Your recording is filed" ], [ mail.to, mail.cc, mail.subject ]
    assert_includes mail.text_part.body.to_s, "Sondage holds no copy."
  end

  test "Log on to interview: a one-time link signs the CLS's window in to the room" do
    speaker, _auth = add_speaker
    post "/api/v1/appointments", headers: @cls, as: :json, params: { speaker_id: speaker.id, slots: [ { date: 2.days.from_now.to_date.iso8601, time: "09:00", time_zone: "Europe/London" } ] }
    m = speaker.interviews.last
    post "/api/v1/web_login", headers: @cls, as: :json, params: { meeting_id: m.id }
    url = response.parsed_body["url"]
    get url
    assert_redirected_to "/meetings/#{m.id}/room"
    travel 3.minutes do
      get url
      assert_response :unauthorized
    end
  end

  test "cassettes cost $50, or $400 for ten" do
    assert_equal [ 5_000, 40_000, 45_000, 80_000 ], [ 1, 10, 11, 20 ].map { |n| Cassette.price_cents(n) }
  end
end
