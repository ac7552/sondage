# The Licensed Sound Professional's page: each recording's audio report (facts about the
# sound, made on the Speaker's computer; never the sound itself). They confirm it, or ask
# for attention with a note. Our recommendation: they review the evidence and ask for a
# listen only where it says "look" or "problem"; the Speaker's app files their word in
# the archive.
class LspReviewsController < ApplicationController
  before_action { require_role(:lsp) }
  before_action { render("practice/lapsed", status: :forbidden) unless performed? || current_user.certified? }
  before_action :set_recording, only: %i[show update]

  def index
    @waiting = Meeting.where(lsp_status: "waiting").where(lsp_id: [ nil, current_user.id ]).includes(:fellow, :host).order(:recorded_at)
    @done = current_user.lsp_reviews.where.not(lsp_status: "waiting").includes(:fellow).order(lsp_confirmed_at: :desc).limit(50)
  end

  def show; end

  def update
    status = params.require(:status).presence_in(%w[confirmed needs_attention]) or return head(:bad_request)
    note = params[:note].to_s.strip.first(2000)
    return redirect_to(lsp_review_path(@recording), alert: "Say what needs attention.") if status == "needs_attention" && note.blank?
    @recording.update!(lsp: current_user, lsp_status: status, lsp_note: note.presence, lsp_confirmed_at: Time.current, lsp_filed_at: nil)
    AuditEvent.record!("lsp.#{status}", actor: current_user, fellow: @recording.fellow, subject: @recording)
    redirect_to lsp_reviews_path, notice: status == "confirmed" ? "Confirmed. It will be filed in the Speaker's archive." : "Sent back to #{@recording.host.name} with your note."
  end

  private

  def set_recording
    @recording = Meeting.where.not(report_json: nil).find(params[:id])
    head :not_found if @recording.lsp_id && @recording.lsp_id != current_user.id
  end
end
