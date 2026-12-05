# "Log on to interview": the CLS's Studio asks for a one-time link that signs its
# interview window in to the room, without a password. The link works for two minutes.
class Api::V1::WebLoginsController < Api::V1::BaseController
  def create
    meeting = Meeting.where(host: current_user, kind: "interview").find(params.require(:meeting_id))
    token = Rails.application.message_verifier(:studio_room).generate({ "user" => current_user.id, "meeting" => meeting.id, "nonce" => SecureRandom.hex(8) }, expires_in: 2.minutes, purpose: :studio_room)
    render json: { url: studio_enter_url(token:) }
  end
end
