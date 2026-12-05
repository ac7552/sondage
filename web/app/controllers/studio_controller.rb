# The web side of Sondage Studio: the CLS's interview window signs in through here,
# and Stripe sends the CLS back here after paying.
class StudioController < ApplicationController
  skip_before_action :authenticate_user!, only: %i[enter paid], raise: false

  def enter
    data = Rails.application.message_verifier(:studio_room).verified(params[:token].to_s, purpose: :studio_room)
    return render(plain: "This link has expired. Go back to Sondage Studio and press Log on again.", status: :unauthorized) unless data
    user = User.find(data["user"])
    meeting = Meeting.where(host: user).find(data["meeting"])
    sign_in(user)
    redirect_to room_meeting_path(meeting)
  end

  def paid
    render plain: params[:cancelled] ? "No payment was taken. You can close this page." : "Thank you. Your cassettes will be in Sondage Studio in a moment. You can close this page."
  end
end
