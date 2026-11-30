# The Certified Legacy Scholar's workspace: their practice. A CLS is an independent
# contractor; Sondage certifies them and sells them recording credits.
class Practice::BaseController < ApplicationController
  before_action { require_role(:historian) }
  before_action :require_certified

  private

  def require_certified
    return if performed? || current_user.certified?
    render "practice/lapsed", status: :forbidden
  end

  def set_speaker
    @speaker = current_user.practice_speakers.find(params[:speaker_id] || params[:id])
  end
end
