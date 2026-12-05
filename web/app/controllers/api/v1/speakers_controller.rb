# A CLS adds a Speaker they've agreed to work with, and gives their Studio a setup code.
class Api::V1::SpeakersController < Api::V1::BaseController
  before_action :require_cls!

  def create
    p = params.require(:speaker).permit(:name, :email, :given_name, :surname, :liaison_name, :liaison_email, :liaison_relationship)
    user = User.new(name: p[:name], email: p[:email], role: "fellow", password: SecureRandom.base58(24))
    speaker = Fellow.new(user:, historian: current_user, stage: "interview", given_name: p[:given_name], surname: p[:surname],
      liaison_name: p[:liaison_name], liaison_email: p[:liaison_email], liaison_relationship: p[:liaison_relationship])
    ActiveRecord::Base.transaction do
      user.save!
      speaker.save!
    end
    _rec, code = SetupCode.issue!(speaker, by: current_user)
    AuditEvent.record!("speaker.created", actor: current_user, fellow: speaker, subject: speaker)
    render json: { speaker: { id: speaker.id, name: speaker.display_name }, setup_code: code }, status: :created
  end

  def setup_code
    speaker = current_user.practice_speakers.find(params[:id])
    _rec, code = SetupCode.issue!(speaker, by: current_user)
    AuditEvent.record!("speaker.setup_code", actor: current_user, fellow: speaker)
    render json: { setup_code: code }
  end

  private

  def require_cls!
    return render(json: { error: "Only a Certified Legacy Scholar can do that." }, status: :forbidden) unless current_user.historian?
    render json: { error: "Your certification needs renewing. Please contact Sondage." }, status: :forbidden unless current_user.certified?
  end
end
