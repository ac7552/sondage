# Stripe tells Sondage a Checkout Session was paid; the CLS's credits are added once
# (the session id is unique in the ledger).
class StripeWebhooksController < ActionController::API
  def create
    event = StripeCheckout.verify!(request.raw_post, request.headers["Stripe-Signature"])
    if event["type"] == "checkout.session.completed"
      s = event.dig("data", "object")
      if s["payment_status"] == "paid" && !CreditEntry.exists?(stripe_session_id: s["id"])
        user = User.find_by(id: s.dig("metadata", "user_id"), role: "historian")
        credits = s.dig("metadata", "credits").to_i
        if user && credits.positive?
          CreditEntry.create!(user:, amount: credits, kind: "purchase", stripe_session_id: s["id"], note: "Stripe #{s['id']}")
          AuditEvent.record!("credits.purchased", actor: user, credits:)
        end
      end
    end
    head :ok
  rescue StripeCheckout::Error, JSON::ParserError
    head :bad_request
  rescue ActiveRecord::RecordNotUnique
    head :ok # Stripe sent it twice
  end
end
