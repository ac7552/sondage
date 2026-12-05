# Cassettes: the CLS buys them (Stripe), issues one to a Speaker, and fills its metadata
# form. The Speaker's Studio records on it, fetches the metadata to file with the
# recording, and says when it's filed; then Sondage deletes the Speaker's details.
class Api::V1::CassettesController < Api::V1::BaseController
  before_action :require_cls!, only: %i[checkout create metadata_update]
  before_action :set_cassette, only: %i[metadata metadata_update technical_manifest started filed]

  def checkout
    url = StripeCheckout.create_session(user: current_user, credits: params.require(:quantity), success_url: studio_paid_url, cancel_url: studio_paid_url(cancelled: 1))
    AuditEvent.record!("credits.checkout", actor: current_user, credits: params[:quantity].to_i)
    render json: { url: }
  rescue StripeCheckout::Error => e
    render json: { error: e.message }, status: :unprocessable_entity
  end

  # Issue a cassette: one credit goes to the Speaker. No confirmation needed.
  def create
    speaker = current_user.practice_speakers.find(params.require(:speaker_id))
    return render(json: { error: "You have no cassettes left. Buy more first." }, status: :unprocessable_entity) if current_user.credits < 1
    cassette = nil
    ActiveRecord::Base.transaction do
      current_user.lock!
      raise ActiveRecord::Rollback if current_user.credits < 1
      cassette = speaker.cassettes.create!(issued_by: current_user, kind: params.require(:kind), episode: params[:episode].presence,
        cls_name: current_user.name, cls_certification_number: current_user.certification_number, cls_certification_expires_on: current_user.certification_expires_on, cls_degrees: current_user.degrees)
      CreditEntry.create!(user: current_user, amount: -1, kind: "issue", created_by: current_user, note: "#{cassette.label} for #{speaker.display_name}")
    end
    return render(json: { error: "You have no cassettes left. Buy more first." }, status: :unprocessable_entity) unless cassette
    AuditEvent.record!("cassette.issued", actor: current_user, fellow: speaker, subject: cassette)
    render json: { cassette: { id: cassette.id, label: cassette.label }, cassettes_in_bank: current_user.credits }, status: :created
  end

  def metadata
    render json: { fields: @cassette.metadata_fields, complete: @cassette.metadata_complete?, technical_manifest: @cassette.technical_manifest.attached? ? @cassette.technical_manifest.filename.to_s : nil, purged: @cassette.metadata_purged_at.present? }
  end

  # Establish Metadata: the Speaker's details and the CLS's, and the technical manifest PDF.
  def metadata_update
    return render(json: { error: "This cassette is filed; its metadata is in the Speaker's archive." }, status: :unprocessable_entity) if @cassette.status == "filed"
    p = params.require(:metadata).permit(:speaker_birthdate, :speaker_location, :speaker_biography, :cls_name, :cls_certification_number, :cls_certification_expires_on, :cls_degrees)
    @cassette.assign_attributes(p)
    if (pdf = params.dig(:technical_manifest, :base64)).present?
      bytes = Base64.strict_decode64(pdf)
      raise ActionController::BadRequest, "The technical manifest must be a PDF." unless bytes.start_with?("%PDF-")
      raise ActionController::BadRequest, "The technical manifest is over 20 MB." if bytes.bytesize > 20.megabytes
      @cassette.technical_manifest.attach(io: StringIO.new(bytes), filename: params.dig(:technical_manifest, :name).presence || "technical-manifest.pdf", content_type: "application/pdf", identify: false)
    end
    @cassette.metadata_completed_at = @cassette.metadata_complete? ? Time.current : nil
    @cassette.save!
    current_user.update!(degrees: @cassette.cls_degrees) if @cassette.cls_degrees.present? && current_user.degrees.blank?
    AuditEvent.record!("cassette.metadata", actor: current_user, fellow: @cassette.fellow, subject: @cassette)
    metadata
  rescue ArgumentError
    render json: { error: "The technical manifest didn't arrive in one piece." }, status: :bad_request
  end

  def technical_manifest
    return head(:not_found) unless @cassette.technical_manifest.attached?
    send_data @cassette.technical_manifest.download, filename: @cassette.technical_manifest.filename.to_s, type: "application/pdf"
  end

  # The Speaker pressed Record: the cassette is used, whatever happens next.
  def started
    @cassette.update!(status: "recording", started_at: @cassette.started_at || Time.current, meeting_id: params[:meeting_id].presence || @cassette.meeting_id) if @cassette.status == "issued"
    AuditEvent.record!("cassette.started", actor: current_user, fellow: @cassette.fellow, subject: @cassette)
    render json: { ok: true }
  end

  # File Away finished: every destination passed its check. Sondage emails the Speaker
  # (and the Family Liaison) and deletes the Speaker's details it was holding.
  def filed
    started_at = Time.iso8601(params.require(:started_at))
    ended_at = Time.iso8601(params.require(:ended_at))
    first = @cassette.status != "filed"
    @cassette.update!(status: "filed", filed_at: @cassette.filed_at || Time.current, started_at: @cassette.started_at || started_at, ended_at:,
      ended_reason: params[:ended_reason].presence_in(%w[completed stopped_early]) || "completed", report_verdict: params[:verdict].to_s.first(20).presence)
    @cassette.meeting&.update!(status: "sealed", recorded_at: started_at)
    if first
      StudioMailer.filed(@cassette, started_at:, ended_at:).deliver_later
      @cassette.purge_metadata!
      AuditEvent.record!("cassette.filed", actor: current_user, fellow: @cassette.fellow, subject: @cassette, destinations: Array(params[:destinations]).size)
    end
    render json: { ok: true, emailed: first }
  rescue ArgumentError
    render json: { error: "started_at and ended_at must be times" }, status: :bad_request
  end

  private

  def require_cls!
    return render(json: { error: "Only a Certified Legacy Scholar can do that." }, status: :forbidden) unless current_user.historian?
    render json: { error: "Your certification needs renewing. Please contact Sondage." }, status: :forbidden unless current_user.certified?
  end

  # A CLS sees the cassettes they issued; a Speaker sees their own.
  def set_cassette
    @cassette = if current_user.historian?
      Cassette.where(issued_by: current_user).find(params[:id])
    elsif current_user.fellow
      current_user.fellow.cassettes.find(params[:id])
    else
      raise ActiveRecord::RecordNotFound
    end
    head :forbidden if %w[started filed].include?(action_name) && !current_user.fellow?
  end
end
