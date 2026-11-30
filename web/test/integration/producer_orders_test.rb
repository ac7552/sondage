require "test_helper"

# Records and tapes: Sondage takes the order, the Senior Fellow's app shares a
# press-ready copy and reports it, the producer works through the steps, and the
# app is told when to take the link down.
class ProducerOrdersTest < ActionDispatch::IntegrationTest
  include ActionMailer::TestHelper

  setup do
    build_world
    @interview.update!(status: "sealed", part: 3)
    @producer = User.create!(name: "Northside Pressing", email: "p@test", password: "pw-123456", role: "producer")
    post "/api/v1/session", params: { email: "f@test", password: "pw-123456" }, as: :json
    @auth = { "Authorization" => "Bearer #{response.parsed_body['token']}" }
  end

  def sign_in(email)
    delete "/sign-out" rescue nil
    post "/sign-in", params: { user: { email:, password: "pw-123456" } }
  end

  def order!(**extra)
    ProducerOrder.create!(fellow: @fellow, meeting: @interview, producer: @producer, medium: "vinyl", copies: 2, ship_to: "Eleanor\n1 Elm St\n\nMarco\n2 Oak Ave", ordered_by: @admin, **extra)
  end

  test "an admin places an order from the Senior Fellow's page" do
    sign_in("a@test")
    get "/fellows/#{@fellow.id}/orders/new"
    assert_response :success
    post "/fellows/#{@fellow.id}/orders", params: { producer_order: { medium: "cassette", copies: 3, meeting_id: @interview.id, producer_id: @producer.id, ship_to: "Eleanor\n1 Elm St" } }
    assert_redirected_to "/fellows/#{@fellow.id}"
    o = ProducerOrder.last
    assert_equal [ "cassette", 3, "ordered", 3 ], [ o.medium, o.copies, o.status, o.sitting ]
  end

  test "only a producer may make it, from this Senior Fellow's own Sitting" do
    o = ProducerOrder.new(fellow: @fellow, meeting: @interview, producer: @historian, medium: "vinyl")
    assert_not o.valid?
    assert_includes o.errors[:producer], "must be a producer"
    other = Fellow.create!(user: User.create!(name: "Other", email: "o@test", password: "pw-123456", role: "fellow"), admin: @admin, birth_year: 1940)
    o = ProducerOrder.new(fellow: other, meeting: @interview, producer: @producer, medium: "vinyl")
    assert_not o.valid?
    assert ProducerOrder.new(fellow: @fellow, meeting: @interview, producer: @producer, medium: "8-track").invalid?
  end

  test "the app sees the order, reports the shared files, and is told to take the link down" do
    o = order!
    get "/api/v1/me", headers: @auth
    mine = response.parsed_body["orders"].first
    assert_equal({ "id" => o.id, "format" => "vinyl", "copies" => 2, "sitting" => 3, "accession_type" => "voice_capsule", "episode" => nil, "number" => 1, "status" => "ordered", "remove_link" => false }, mine.except("producer", "share_url"))
    assert_nil mine["share_url"]

    assert_enqueued_emails 1 do
      post "/api/v1/orders/#{o.id}/files", headers: @auth, as: :json, params: {
        share_url: "https://www.dropbox.com/scl/fo/abc", folder: "for-producer-order-#{o.id}",
        files: [ { name: "x_press-side-a_2027-02-02.wav", sha512: "a" * 128, bytes: 10, what: "Side A" } ] }
    end
    assert_response :success
    assert_equal "files_sent", o.reload.status
    assert_equal "x_press-side-a_2027-02-02.wav", o.files.first["name"]

    # The producer downloads and checks the files.
    sign_in("p@test")
    get "/orders/#{o.id}"
    assert_select "a[href='https://www.dropbox.com/scl/fo/abc']", text: "Open the files"
    patch "/orders/#{o.id}", params: { step: "received" }
    assert_equal "received", o.reload.status

    # Now the app is asked to take the link down, and says it has.
    get "/api/v1/me", headers: @auth
    mine = response.parsed_body["orders"].first
    assert_equal true, mine["remove_link"]
    assert_equal "https://www.dropbox.com/scl/fo/abc", mine["share_url"]
    post "/api/v1/orders/#{o.id}/link_removed", headers: @auth, as: :json
    assert_nil o.reload.share_url
    get "/api/v1/me", headers: @auth
    assert_equal false, response.parsed_body["orders"].first["remove_link"]
    get "/orders/#{o.id}"
    assert_select "a", text: "Open the files", count: 0
  end

  test "the producer's steps go in order, and they see only their own orders" do
    o = order!(status: "files_sent", share_url: "https://www.dropbox.com/scl/fo/abc")
    sign_in("p@test")
    patch "/orders/#{o.id}", params: { step: "shipped" }
    assert_equal "files_sent", o.reload.status
    %w[received made shipped files_deleted].each { |step| patch "/orders/#{o.id}", params: { step: } }
    o.reload
    assert_equal "shipped", o.status
    assert o.files_deleted_at
    get "/"
    assert_redirected_to "/orders"
    get "/fellows/#{@fellow.id}"
    assert_response :not_found

    other = User.create!(name: "Other Pressing", email: "p2@test", password: "pw-123456", role: "producer")
    sign_in(other.email)
    get "/orders/#{o.id}"
    assert_response :not_found
  end

  test "another Fellow's order and switched-off orders answer not found" do
    o = order!
    Feature.with do
      post "/api/v1/orders/#{o.id}/link_removed", headers: @auth, as: :json
      assert_response :not_found
      get "/api/v1/me", headers: @auth
      assert_equal [], response.parsed_body["orders"]
    end
    other_user = User.create!(name: "Other", email: "o@test", password: "pw-123456", role: "fellow")
    Fellow.create!(user: other_user, admin: @admin, birth_year: 1940)
    post "/api/v1/session", params: { email: "o@test", password: "pw-123456" }, as: :json
    post "/api/v1/orders/#{o.id}/link_removed", headers: { "Authorization" => "Bearer #{response.parsed_body['token']}" }, as: :json
    assert_response :not_found
  end
end
