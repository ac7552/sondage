# Records, cassettes, thumb drives and bound transcripts of a recording, made by a vendor.
#
# Sondage takes the order (admin). The Senior Fellow's app shares a press-ready copy
# from their own Dropbox and sends the link here; the producer downloads it, checks it,
# makes and posts the copies, and says so at each step. Once the producer has the
# files, the Senior Fellow's app takes the link down.
class ProducerOrdersController < ApplicationController
  requires_feature :producer_orders
  before_action :require_admin, only: %i[new create share]
  before_action :set_fellow, only: %i[new create]
  before_action :set_order, only: %i[show update share]

  def index
    return head(:forbidden) unless current_user.admin? || current_user.producer?
    @orders = (current_user.admin? ? ProducerOrder.all : current_user.producer_orders).includes(:fellow, :meeting, :producer).newest_first
  end

  def show; end

  def new
    @order = @fellow.producer_orders.new(medium: params[:medium].presence_in(ProducerOrder::FORMATS.keys) || "vinyl",
      meeting: @fellow.interviews.where(status: "sealed").order(:part).last)
  end

  def create
    @order = @fellow.producer_orders.new(order_params.merge(ordered_by: current_user))
    if @order.save
      audit("order.created", subject: @order, medium: @order.medium, copies: @order.copies)
      redirect_to fellow_path(@fellow), notice: "Ordered. #{@fellow.display_name.split.first}'s app will offer to send the recording to #{@order.producer.name}."
    else
      render :new, status: :unprocessable_entity
    end
  end

  # The producer's steps: received (files downloaded and checked), made, shipped,
  # and files_deleted (their copy of the files is gone).
  def update
    step = params.require(:step).to_s
    before = { "received" => "files_sent", "made" => "received", "shipped" => "made" }
    if step == "files_deleted"
      @order.update!(files_deleted_at: Time.current)
      AuditEvent.record!("order.files_deleted", actor: current_user, fellow: @order.fellow, subject: @order)
      notice = "Thank you. Noted that your copy of the files is deleted."
    elsif before.key?(step) && @order.status == before[step]
      @order.advance!(step, by: current_user)
      notice = { "received" => "Thank you. The sharing link will now be taken down.", "made" => "Marked as made.", "shipped" => "Marked as shipped." }[step]
    else
      return redirect_to(producer_order_path(@order), alert: "That step isn't next for this order.")
    end
    redirect_to producer_order_path(@order), notice:
  end

  # When there was no Dropbox connection, a helper shares the folder by hand and pastes
  # the link here.
  def share
    @order.update!(share_url: params.require(:share_url).strip, link_removed_at: nil,
      status: (@order.status == "ordered" ? "files_sent" : @order.status), files_sent_at: @order.files_sent_at || Time.current)
    ProducerMailer.files_ready(@order).deliver_later
    AuditEvent.record!("order.link_added", actor: current_user, fellow: @order.fellow, subject: @order)
    redirect_to producer_order_path(@order), notice: "Link saved, and #{@order.producer.name} has been emailed."
  rescue ActiveRecord::RecordInvalid => e
    redirect_to producer_order_path(@order), alert: e.record.errors.full_messages.to_sentence
  end

  private

  def set_order
    @order = ProducerOrder.find(params[:id])
    head :not_found unless current_user.admin? || @order.producer_id == current_user.id
  end

  def order_params
    params.require(:producer_order).permit(:meeting_id, :producer_id, :medium, :copies, :ship_to, :notes)
  end
end
