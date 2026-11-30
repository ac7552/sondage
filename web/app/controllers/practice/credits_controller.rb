# A CLS's recording credits: the balance, the ledger, and buying more.
class Practice::CreditsController < Practice::BaseController
  def index
    @entries = current_user.credit_entries.includes(:meeting).order(created_at: :desc).limit(200)
    @credits = current_user.credits
  end

  def checkout
    credits = params.require(:credits).to_i.clamp(1, 100)
    url = StripeCheckout.create_session(user: current_user, credits:, success_url: done_practice_credits_url, cancel_url: practice_credits_url)
    AuditEvent.record!("credits.checkout", actor: current_user, credits:)
    redirect_to url, allow_other_host: true
  rescue StripeCheckout::Error, ActionController::ParameterMissing => e
    redirect_to practice_credits_path, alert: e.message
  end

  # Back from Stripe. The credits appear once Stripe's webhook arrives (usually at once).
  def done
    redirect_to practice_credits_path, notice: "Thank you. Your credits will appear here in a moment."
  end
end
