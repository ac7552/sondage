require "test_helper"

# Resounder, the CLS's side and the LSP's: a Certified Legacy Scholar adds a Speaker,
# gives their app a setup code, books recordings with credits, allows private addenda;
# the Speaker's app reports the first Record, the audio report and the LSP's word filed.
class ResounderClsTest < ActionDispatch::IntegrationTest
  setup do
    build_world
    @historian.update!(certification_number: "CLS-0007", certification_expires_on: 1.year.from_now.to_date)
    @lsp = User.create!(name: "Ana Ortiz", email: "lsp@test", password: "pw-123456", role: "lsp", certification_number: "LSP-0042", certification_expires_on: 1.year.from_now.to_date)
    @producer = User.create!(name: "Northside Pressing", email: "p@test", password: "pw-123456", role: "producer")
    CreditEntry.create!(user: @historian, amount: 3, kind: "grant", created_by: @admin)
  end

  def sign_in(email)
    delete "/sign-out" rescue nil
    post "/sign-in", params: { user: { email:, password: "pw-123456" } }
  end

  def add_speaker!
    sign_in("h@test")
    post "/practice/speakers", params: {
      user: { name: "María Núñez", email: "maria@test" },
      fellow: { given_name: "María", surname: "Núñez", convocation_year: 2027, liaison_name: "Ana Núñez", liaison_relationship: "daughter", liaison_email: "ana@test" }
    }
    Fellow.order(:id).last
  end

  def pair!(speaker)
    post "/practice/speakers/#{speaker.id}/setup_code"
    code = response.body[/id="setup-code">([A-Z0-9]{4}-[A-Z0-9]{4})</, 1]
    assert code, "the setup code should be shown once"
    post "/api/v1/pair", params: { code: code.downcase, client: "test" }, as: :json
    assert_response :created
    { "Authorization" => "Bearer #{response.parsed_body['token']}" }
  end

  test "a CLS adds a Speaker, whose app signs in once with a setup code" do
    speaker = add_speaker!
    assert_redirected_to "/practice/speakers/#{speaker.id}"
    assert_equal [ @historian, "2027-nunez-maria", "Ana Núñez" ], [ speaker.historian, speaker.season_key, speaker.liaison_name ]
    post "/practice/speakers/#{speaker.id}/setup_code"
    code = response.body[/id="setup-code">([A-Z0-9]{4}-[A-Z0-9]{4})</, 1]
    post "/api/v1/pair", params: { code: }, as: :json
    assert_response :created
    assert_equal "fellow", response.parsed_body.dig("user", "role")
    post "/api/v1/pair", params: { code: }, as: :json # works once
    assert_response :unprocessable_entity
  end

  test "an older code stops working when a new one is made, and codes expire" do
    speaker = add_speaker!
    old, old_code = SetupCode.issue!(speaker, by: @historian)
    _new, new_code = SetupCode.issue!(speaker, by: @historian)
    assert_nil SetupCode.redeem(old_code)
    assert SetupCode.redeem(new_code)
    travel 15.days do
      assert_nil SetupCode.redeem(new_code)
    end
  end

  test "a CLS sees only their own Speakers" do
    speaker = add_speaker!
    other = User.create!(name: "Other CLS", email: "h2@test", password: "pw-123456", role: "historian")
    sign_in("h2@test")
    get "/practice/speakers/#{speaker.id}"
    assert_response :not_found
  end

  test "booking reserves a credit, the first Record spends it, cancelling before then releases it" do
    speaker = add_speaker!
    post "/practice/speakers/#{speaker.id}/recordings", params: { meeting: { accession_type: "season_episode", episode: "formation", scheduled_at: 2.days.from_now }, add_ons: [ { medium: "vinyl", copies: 2 } ], producer_id: @producer.id }
    rec = speaker.interviews.last
    assert_equal [ "Season episode · Formation", "reserved", 2 ], [ rec.recording_label, rec.credit_state, @historian.credits ]
    assert_equal [ "vinyl" ], rec.producer_orders.pluck(:medium)

    post "/practice/speakers/#{speaker.id}/recordings", params: { meeting: { accession_type: "voice_capsule", scheduled_at: 3.days.from_now } }
    capsule = speaker.interviews.last
    assert_equal [ 1, "Voice Capsule 01" ], [ @historian.credits, capsule.recording_label ]
    delete "/practice/speakers/#{speaker.id}/recordings/#{capsule.id}"
    assert_equal [ 2, "released" ], [ @historian.credits, capsule.reload.credit_state ]

    auth = pair!(speaker)
    get "/api/v1/me", headers: auth
    body = response.parsed_body
    assert_equal [ "season_episode", "formation" ], body.dig("interviews", 0).values_at("accession_type", "episode")
    assert_equal({ "name" => "Ana Núñez", "relationship" => "daughter", "shared_at" => nil }, body.dig("fellow", "liaison"))
    assert_equal [], body["orders"], "a vendor order waits until its recording is filed"
    assert_equal 600, body.dig("sitting", "pause_limit_seconds")
    assert_equal 3, body.dig("sitting", "destinations_required")

    post "/api/v1/interviews/#{rec.id}/started", headers: auth, as: :json
    post "/api/v1/interviews/#{rec.id}/started", headers: auth, as: :json # once only
    assert_equal [ "spent", 2 ], [ rec.reload.credit_state, @historian.credits ]
    sign_in("h@test")
    delete "/practice/speakers/#{speaker.id}/recordings/#{rec.id}"
    assert_equal "spent", rec.reload.credit_state, "a recording that has started can't be cancelled"

    post "/api/v1/interviews/#{rec.id}/sitting", headers: auth, params: { started_at: "2027-02-02T14:00:00Z", ended_at: "2027-02-02T14:50:00Z", ended_reason: "paused_too_long" }, as: :json
    assert_equal [ "sealed", "paused_too_long" ], rec.reload.values_at(:status, :ended_reason)
    get "/api/v1/me", headers: auth
    assert_equal [ "vinyl", "ordered" ], response.parsed_body.dig("orders", 0).values_at("format", "status")
  end

  test "without credits, nothing can be booked" do
    speaker = add_speaker!
    CreditEntry.create!(user: @historian, amount: -3, kind: "reserve", created_by: @historian)
    post "/practice/speakers/#{speaker.id}/recordings", params: { meeting: { accession_type: "voice_capsule", scheduled_at: 2.days.from_now } }
    assert_response :unprocessable_entity
    assert_empty speaker.interviews
  end

  test "private addenda: the CLS allows them (reserving credits), the Speaker records them, numbered" do
    speaker = add_speaker!
    patch "/practice/speakers/#{speaker.id}", params: { fellow: { addenda_allocated: 2 } }
    assert_equal [ 2, 1 ], [ speaker.reload.addenda_allocated, @historian.credits ]
    patch "/practice/speakers/#{speaker.id}", params: { fellow: { addenda_allocated: 5 } }
    assert_equal 2, speaker.reload.addenda_allocated, "not enough credits for three more"
    auth = pair!(speaker)
    post "/api/v1/addenda", headers: auth, as: :json
    assert_response :created
    a = response.parsed_body["interview"]
    assert_equal [ "private_addendum", 1, nil ], a.values_at("accession_type", "number", "historian")
    post "/api/v1/addenda", headers: auth, as: :json
    assert_equal 2, response.parsed_body.dig("interview", "number")
    post "/api/v1/addenda", headers: auth, as: :json
    assert_response :unprocessable_entity
    sign_in("h@test")
    patch "/practice/speakers/#{speaker.id}", params: { fellow: { addenda_allocated: 1 } }
    assert_equal 2, speaker.reload.addenda_allocated, "can't take back what was recorded"
  end

  test "the audio report goes to the LSP, who confirms; the app files it and says so" do
    speaker = add_speaker!
    post "/practice/speakers/#{speaker.id}/recordings", params: { meeting: { accession_type: "voice_capsule", scheduled_at: 2.days.from_now } }
    rec = speaker.interviews.last
    auth = pair!(speaker)
    report = { recording: "voice-capsule-01", verdict: "look", sides: [ { side: "Side A", seconds: 1320, verdict: "look", checks: [ { check: "format", status: "ok", says: "32-bit float, 48000 Hz, 2 channels" }, { check: "spectrum: Speaker", status: "look", says: "Very little above 10 kHz." } ] } ] }
    post "/api/v1/interviews/#{rec.id}/report", headers: auth, params: { report: }, as: :json
    assert_equal "waiting", rec.reload.lsp_status

    sign_in("lsp@test")
    get "/lsp"
    assert_includes response.body, "Voice Capsule 01"
    get "/lsp/#{rec.id}"
    assert_includes response.body, "Very little above 10 kHz."
    patch "/lsp/#{rec.id}", params: { status: "needs_attention" }
    assert_equal "waiting", rec.reload.lsp_status, "needs attention needs a note"
    patch "/lsp/#{rec.id}", params: { status: "confirmed" }
    assert_equal [ "confirmed", @lsp ], [ rec.reload.lsp_status, rec.lsp ]

    get "/api/v1/me", headers: auth
    i = response.parsed_body["interviews"].find { |x| x["id"] == rec.id }
    assert_equal [ "confirmed", false, "LSP-0042" ], [ i["lsp_status"], i["lsp_filed"], i.dig("lsp", "certification_number") ]
    post "/api/v1/interviews/#{rec.id}/lsp_filed", headers: auth, as: :json
    assert rec.reload.lsp_filed_at
  end

  test "the Family Liaison is ticked once the CLS says the folder is shared" do
    speaker = add_speaker!
    patch "/practice/speakers/#{speaker.id}/liaison_shared"
    assert speaker.reload.liaison_shared_at
    patch "/practice/speakers/#{speaker.id}", params: { fellow: { liaison_google_account: "someone.else@gmail.com" } }
    assert_nil speaker.reload.liaison_shared_at, "shared with a different account: ask again"
  end

  test "a lapsed certification stops the practice until it's renewed" do
    @historian.update!(certification_expires_on: 1.day.ago.to_date)
    sign_in("h@test")
    get "/practice"
    assert_response :forbidden
    assert_includes response.body, "needs renewing"
  end

  test "Stripe: a paid checkout adds credits once; a forged one adds none" do
    Rails.configuration.x.stripe_webhook_secret = "whsec_test"
    payload = { type: "checkout.session.completed", data: { object: { id: "cs_test_1", payment_status: "paid", metadata: { user_id: @historian.id.to_s, credits: "6" } } } }.to_json
    t = Time.current.to_i
    sig = OpenSSL::HMAC.hexdigest("SHA256", "whsec_test", "#{t}.#{payload}")
    2.times { post "/stripe/webhook", params: payload, headers: { "Stripe-Signature" => "t=#{t},v1=#{sig}", "CONTENT_TYPE" => "application/json" } }
    assert_equal 9, @historian.credits
    post "/stripe/webhook", params: payload.sub("cs_test_1", "cs_test_2"), headers: { "Stripe-Signature" => "t=#{t},v1=#{sig}", "CONTENT_TYPE" => "application/json" }
    assert_response :bad_request
    assert_equal 9, @historian.credits
  ensure
    Rails.configuration.x.stripe_webhook_secret = nil
  end

  test "an admin invites a CLS or an LSP and grants credits" do
    sign_in("a@test")
    post "/admin/invites", params: { user: { role: "lsp", name: "Sam Lee", email: "sam@test", certification_number: "LSP-0100", certification_expires_on: 1.year.from_now.to_date } }
    assert_equal [ "lsp", "LSP-0100" ], User.find_by(email: "sam@test").values_at(:role, :certification_number)
    post "/admin/invites/grant", params: { user_id: @historian.id, amount: 4 }
    assert_equal 7, @historian.credits
  end

  test "the credit ledger is never edited" do
    e = CreditEntry.last
    assert_raises(ActiveRecord::ReadOnlyRecord) { e.update!(amount: 100) }
  end
end
