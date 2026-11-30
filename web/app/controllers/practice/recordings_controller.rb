# Booking a recording for a Speaker: a Voice Capsule or a Season episode (named for one
# of the Six Frames). Booking reserves a credit; it's spent when the Speaker first presses
# Record, and released if the booking is cancelled before then. Add-ons become orders
# for a vendor, sent by the Speaker's app once the recording is filed.
class Practice::RecordingsController < Practice::BaseController
  before_action :set_speaker
  before_action :set_recording, only: %i[edit update destroy]

  def new
    @recording = @speaker.meetings.new(accession_type: "season_episode", episode: next_frame, media_type: "audio", scheduled_at: 1.week.from_now.change(hour: 10))
  end

  def create
    @recording = @speaker.meetings.new(recording_params.merge(host: current_user, kind: "interview", media_type: "audio"))
    @recording.title = @recording.recording_label if @recording.title.blank?
    return render_error("You have no credits left. Buy more, or ask Sondage.") if current_user.credits < 1
    add_ons = Array(params[:add_ons]).map { |a| a.permit(:medium, :copies).to_h }.select { |a| ProducerOrder::FORMATS.key?(a["medium"]) && a["copies"].to_i.positive? }
    producer = User.find_by(id: params[:producer_id], role: "producer") if add_ons.any?
    return render_error("Choose who will make the add-ons.") if add_ons.any? && !producer
    ActiveRecord::Base.transaction do
      @recording.assign_attributes(credit_state: "reserved", add_ons_json: add_ons.to_json)
      @recording.title = @recording.recording_label
      @recording.save!
      CreditEntry.create!(user: current_user, meeting: @recording, amount: -1, kind: "reserve", created_by: current_user, note: "#{@recording.recording_label} for #{@speaker.display_name}")
      add_ons.each do |a|
        @speaker.producer_orders.create!(meeting: @recording, producer:, medium: a["medium"], copies: a["copies"].to_i, ordered_by: current_user, ship_to: params[:ship_to], notes: params[:notes])
      end
      AuditEvent.record!("recording.booked", actor: current_user, fellow: @speaker, subject: @recording, add_ons: add_ons.size)
    end
    redirect_to practice_speaker_path(@speaker), notice: "Booked: #{@recording.recording_label}. One credit is reserved for it."
  rescue ActiveRecord::RecordInvalid => e
    render_error(e.record.errors.full_messages.to_sentence)
  end

  def edit; end

  # Reschedule (only before the Speaker has pressed Record).
  def update
    return redirect_to(practice_speaker_path(@speaker), alert: "This recording has started; it can't be changed.") if @recording.started? || @recording.sealed?
    @recording.update!(scheduled_at: params.require(:meeting)[:scheduled_at])
    AuditEvent.record!("recording.rescheduled", actor: current_user, fellow: @speaker, subject: @recording)
    redirect_to practice_speaker_path(@speaker), notice: "Rescheduled."
  rescue ActiveRecord::RecordInvalid => e
    redirect_to practice_speaker_path(@speaker), alert: e.record.errors.full_messages.to_sentence
  end

  # Cancel (only before the Speaker has pressed Record): the credit comes back.
  def destroy
    return redirect_to(practice_speaker_path(@speaker), alert: "This recording has started; it can't be cancelled.") if @recording.started? || @recording.sealed?
    ActiveRecord::Base.transaction do
      @recording.update!(cancelled_at: Time.current, status: "completed", credit_state: (@recording.credit_state == "reserved" ? "released" : @recording.credit_state))
      CreditEntry.create!(user: current_user, meeting: @recording, amount: 1, kind: "release", created_by: current_user, note: "#{@recording.recording_label} cancelled") if @recording.credit_state == "released"
      @recording.producer_orders.where(status: "ordered").destroy_all
      AuditEvent.record!("recording.cancelled", actor: current_user, fellow: @speaker, subject: @recording)
    end
    redirect_to practice_speaker_path(@speaker), notice: "Cancelled. The credit is back."
  end

  private

  def set_recording
    @recording = @speaker.interviews.find(params[:id])
    head :not_found if @recording.addendum?
  end

  def recording_params
    params.require(:meeting).permit(:accession_type, :episode, :scheduled_at).tap { |p| p.delete(:accession_type) if p[:accession_type] == "private_addendum" }
  end

  # The next of the Six Frames not booked yet.
  def next_frame
    taken = @speaker.interviews.where(accession_type: "season_episode", cancelled_at: nil).pluck(:episode)
    (Meeting::FRAMES - taken).first || Meeting::FRAMES.first
  end

  def render_error(message)
    @recording ||= @speaker.meetings.new
    flash.now[:alert] = message
    render :new, status: :unprocessable_entity
  end
end
