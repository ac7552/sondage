# The Speaker records on their own: a private addendum. Numbered here, from the number
# the CLS allowed (each reserved a credit when allowed). Its content never reaches
# Sondage or the CLS; the CLS sees only that it exists.
class Api::V1::AddendaController < Api::V1::BaseController
  include InterviewJson
  before_action :require_fellow!

  def create
    meeting = nil
    Fellow.transaction do
      @fellow.lock!
      return render(json: { error: "No private addenda left. Your Legacy Scholar can allow more." }, status: :unprocessable_entity) if @fellow.addenda_left < 1
      return render(json: { error: "Your Legacy Scholar isn't set up yet. Please call Sondage." }, status: :unprocessable_entity) unless @fellow.historian
      number = @fellow.next_number("private_addendum")
      meeting = @fellow.meetings.create!(host: @fellow.historian, kind: "interview", media_type: "audio", title: "Private addendum #{format('%02d', number)}",
        accession_type: "private_addendum", number:, scheduled_at: Time.current, credit_state: "spent")
    end
    AuditEvent.record!("addendum.opened", actor: current_user, fellow: @fellow, subject: meeting)
    render json: { interview: interview_json(meeting, current_user) }, status: :created
  end
end
