# What the Speaker's app tells Sondage about a recording, beyond its start and end
# (sittings_controller): the first Record press (the credit is spent), the audio report
# for the Licensed Sound Professional (facts about the sound, never the sound), and that
# the LSP's word has been filed in the archive.
class Api::V1::RecordingsController < Api::V1::BaseController
  before_action :require_fellow!
  before_action { @meeting = @fellow.interviews.find(params[:id]) }

  def started
    Meeting.transaction do
      @meeting.lock!
      unless @meeting.started?
        @meeting.update!(recording_started_at: Time.current, status: "in_progress")
        if @meeting.credit_state == "reserved"
          @meeting.update!(credit_state: "spent")
          CreditEntry.create!(user: @meeting.host, meeting: @meeting, amount: 0, kind: "spend", note: @meeting.recording_label)
        end
        AuditEvent.record!("recording.started", actor: current_user, fellow: @fellow, subject: @meeting)
      end
    end
    render json: { ok: true }
  end

  REPORT_LIMIT = 64.kilobytes

  def report
    report = params.require(:report).permit!.to_h
    json = report.to_json
    raise ActionController::BadRequest, "The report is too large." if json.bytesize > REPORT_LIMIT
    @meeting.update!(report_json: json, lsp_status: (@meeting.lsp_required ? "waiting" : nil), lsp_confirmed_at: nil, lsp_filed_at: nil)
    AuditEvent.record!("recording.report", actor: current_user, fellow: @fellow, subject: @meeting, verdict: report["verdict"])
    render json: { ok: true }
  end

  def lsp_filed
    @meeting.update!(lsp_filed_at: Time.current)
    AuditEvent.record!("recording.lsp_filed", actor: current_user, fellow: @fellow, subject: @meeting)
    render json: { ok: true }
  end
end
