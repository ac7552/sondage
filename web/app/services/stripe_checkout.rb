require "net/http"
require "openssl"

# Stripe Checkout for cassettes, over plain HTTPS (no gem): $50 each, or $400 for ten
# (Stephen). A Checkout Session priced inline; Stripe's webhook says when it's paid.
# Only the session's id and the number of cassettes are kept; card details never touch
# Sondage.
module StripeCheckout
  API = URI("https://api.stripe.com/v1/checkout/sessions")
  TOLERANCE = 5.minutes

  class Error < StandardError; end

  def self.configured? = Rails.configuration.x.stripe_secret_key.present?

  # Returns the URL to send the CLS to.
  def self.create_session(user:, credits:, success_url:, cancel_url:)
    raise Error, "Buying cassettes online isn't set up yet. Please ask Sondage." unless configured?
    credits = credits.to_i
    raise Error, "Choose between 1 and 100 cassettes." unless credits.between?(1, 100)
    tens, ones = credits.divmod(10)
    items = []
    items << [ "Ten Sondage cassettes", Cassette::TEN_PRICE_CENTS, tens ] if tens.positive?
    items << [ "One Sondage cassette", Cassette::PRICE_CENTS, ones ] if ones.positive?
    form = { "mode" => "payment" }
    items.each_with_index do |(name, cents, qty), i|
      form["line_items[#{i}][price_data][currency]"] = "usd"
      form["line_items[#{i}][price_data][unit_amount]"] = cents.to_s
      form["line_items[#{i}][price_data][product_data][name]"] = name
      form["line_items[#{i}][quantity]"] = qty.to_s
    end
    form.merge!(
      "client_reference_id" => user.id.to_s,
      "customer_email" => user.email,
      "metadata[user_id]" => user.id.to_s,
      "metadata[credits]" => credits.to_i.to_s,
      "success_url" => success_url,
      "cancel_url" => cancel_url
    )
    req = Net::HTTP::Post.new(API)
    req.basic_auth(Rails.configuration.x.stripe_secret_key, "")
    req.set_form_data(form)
    res = Net::HTTP.start(API.host, API.port, use_ssl: true, open_timeout: 10, read_timeout: 20) { |h| h.request(req) }
    body = JSON.parse(res.body) rescue {}
    raise Error, body.dig("error", "message") || "Stripe didn't answer (#{res.code})." unless res.is_a?(Net::HTTPSuccess) && body["url"]
    body["url"]
  end

  # Checks the Stripe-Signature header ("t=…,v1=…") against the endpoint's secret.
  def self.verify!(payload, header, secret: Rails.configuration.x.stripe_webhook_secret, now: Time.current)
    raise Error, "No webhook secret set." if secret.blank?
    parts = header.to_s.split(",").map { |kv| kv.split("=", 2) }
    t = parts.find { |k, _| k == "t" }&.last.to_i
    sigs = parts.select { |k, _| k == "v1" }.map(&:last)
    raise Error, "Too old." if t.zero? || (now.to_i - t).abs > TOLERANCE
    expected = OpenSSL::HMAC.hexdigest("SHA256", secret, "#{t}.#{payload}")
    raise Error, "Bad signature." unless sigs.any? { |s| ActiveSupport::SecurityUtils.secure_compare(s, expected) }
    JSON.parse(payload)
  end
end
