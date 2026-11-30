# Sondage invites a Certified Legacy Scholar or a Licensed Sound Professional, with
# their certification, and grants CLS credits by hand (e.g. before Stripe is set up).
class Admin::InvitesController < ApplicationController
  before_action :require_admin

  def new
    @user = User.new(role: params[:role].presence_in(%w[historian lsp]) || "historian", certification_expires_on: 1.year.from_now.to_date)
    @scholars = User.where(role: "historian").order(:name)
  end

  def create
    @user = User.new(params.require(:user).permit(:name, :email, :phone, :role, :certification_number, :certification_expires_on).merge(password: SecureRandom.base58(24)))
    @user.role = "historian" unless @user.role.in?(%w[historian lsp])
    if @user.save
      @user.send_reset_password_instructions
      AuditEvent.record!("user.invited", actor: current_user, subject: @user, role: @user.role)
      redirect_to new_admin_invite_path, notice: "#{@user.name} is invited. We've emailed #{@user.email} a link to choose a password."
    else
      @scholars = User.where(role: "historian").order(:name)
      render :new, status: :unprocessable_entity
    end
  end

  def grant
    user = User.find_by!(id: params.require(:user_id), role: "historian")
    amount = params.require(:amount).to_i
    return redirect_to(new_admin_invite_path, alert: "Grant between 1 and 100 credits.") unless amount.between?(1, 100)
    CreditEntry.create!(user:, amount:, kind: "grant", created_by: current_user, note: params[:note].presence || "Granted by Sondage")
    AuditEvent.record!("credits.granted", actor: current_user, subject: user, credits: amount)
    redirect_to new_admin_invite_path, notice: "Granted #{amount} credit#{'s' if amount != 1} to #{user.name}."
  end
end
