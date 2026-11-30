# The Senior Fellow's app reports that the press-ready copy is shared (with the link,
# the folder's name and each file's SHA-512), and later that the link is taken down.
# The files themselves never reach Sondage.
class Api::V1::OrdersController < Api::V1::BaseController
  requires_feature :producer_orders
  before_action :require_fellow!
  before_action { @order = @fellow.producer_orders.find(params[:id]) }

  def files
    files = Array(params.require(:files)).map { |f| f.permit(:name, :sha512, :bytes, :what).to_h }
    raise ActionController::BadRequest, "No files." if files.empty?
    @order.update!(share_url: params[:share_url].presence, folder: params[:folder], files_json: files.to_json,
      files_sent_at: Time.current, link_removed_at: nil, status: (@order.status == "ordered" ? "files_sent" : @order.status))
    ProducerMailer.files_ready(@order).deliver_later if @order.share_url
    AuditEvent.record!("order.files_sent", actor: current_user, fellow: @fellow, subject: @order, files: files.size, shared: @order.share_url.present?)
    render json: { ok: true }
  end

  # The app couldn't make or share the vendor's folder yet (it tries again next time).
  def problem
    AuditEvent.record!("order.problem", actor: current_user, fellow: @fellow, subject: @order, error: params[:error].to_s.first(300))
    render json: { ok: true }
  end

  def link_removed
    @order.update!(link_removed_at: Time.current, share_url: nil)
    AuditEvent.record!("order.link_removed", actor: current_user, fellow: @fellow, subject: @order)
    render json: { ok: true }
  end
end
