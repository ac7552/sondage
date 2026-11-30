# A Speaker's app signs in with the one-time setup code their CLS gives them. The code
# is used up; the app keeps the token it gets back. (Our recommendation in place of a
# password the Speaker would have to remember.)
class Api::V1::PairingsController < Api::V1::BaseController
  skip_before_action :authenticate!
  include ActionController::RateLimiting
  rate_limit to: 10, within: 10.minutes, with: -> { render json: { error: "Too many tries. Please wait a few minutes, or call your Legacy Scholar." }, status: :too_many_requests }

  def create
    code = SetupCode.redeem(params.require(:code))
    return render(json: { error: "That code isn't right. Check it with your Legacy Scholar; each code works once." }, status: :unprocessable_entity) unless code
    user = code.fellow.user
    return render(json: { error: "This account is closed. Please call Sondage." }, status: :forbidden) if code.fellow.deceased?
    client = params[:client].to_s.first(100)
    code.update!(used_at: Time.current, used_by_client: client)
    token = ApiToken.issue!(user, client:)
    AuditEvent.record!("desktop.paired", actor: user, fellow: code.fellow, subject: code, client:)
    render json: { token:, user: { id: user.id, name: user.name, email: user.email, role: user.role } }, status: :created
  end
end
