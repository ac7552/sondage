# A CLS's Speakers: add one, keep their details and Family Liaison, give their app a
# setup code, and allow private addenda (each reserves a credit).
class Practice::SpeakersController < Practice::BaseController
  before_action :set_speaker, only: %i[show update setup_code liaison_shared]

  def index
    @speakers = current_user.practice_speakers.includes(:user, :meetings).order(:created_at)
    @credits = current_user.credits
  end

  def new
    @user = User.new(role: "fellow")
    @speaker = Fellow.new
  end

  def create
    @user = User.new(params.require(:user).permit(:name, :email, :phone).merge(role: "fellow", password: SecureRandom.base58(24)))
    @speaker = Fellow.new(speaker_params.merge(user: @user, historian: current_user, stage: "interview"))
    ActiveRecord::Base.transaction do
      @user.save!
      @speaker.save!
      AuditEvent.record!("speaker.created", actor: current_user, fellow: @speaker, subject: @speaker)
    end
    redirect_to practice_speaker_path(@speaker), notice: "#{@speaker.display_name} has been added. Give them a setup code for their app when you're ready."
  rescue ActiveRecord::RecordInvalid
    render :new, status: :unprocessable_entity
  end

  def show
    @recordings = @speaker.interviews.includes(:producer_orders, :lsp).order(:scheduled_at, :id)
    @credits = current_user.credits
  end

  def update
    before = @speaker.addenda_allocated
    attrs = speaker_params
    wanted = attrs.key?(:addenda_allocated) ? attrs[:addenda_allocated].to_i : before
    delta = wanted - before
    if wanted < @speaker.addenda.count
      return redirect_to(practice_speaker_path(@speaker), alert: "#{@speaker.display_name.split.first} has already recorded #{@speaker.addenda.count}.")
    end
    if delta > current_user.credits
      return redirect_to(practice_speaker_path(@speaker), alert: "Allowing #{delta} more needs #{delta} credits; you have #{current_user.credits}.")
    end
    ActiveRecord::Base.transaction do
      @speaker.update!(attrs)
      @speaker.update!(liaison_shared_at: nil) if @speaker.saved_change_to_liaison_google_account?
      if delta.positive?
        CreditEntry.create!(user: current_user, amount: -delta, kind: "reserve", created_by: current_user, note: "#{delta} private addend#{delta == 1 ? 'um' : 'a'} for #{@speaker.display_name}")
      elsif delta.negative?
        CreditEntry.create!(user: current_user, amount: -delta, kind: "release", created_by: current_user, note: "#{-delta} private addend#{delta == -1 ? 'um' : 'a'} for #{@speaker.display_name} no longer allowed")
      end
      AuditEvent.record!("speaker.updated", actor: current_user, fellow: @speaker, subject: @speaker)
    end
    redirect_to practice_speaker_path(@speaker), notice: "Saved."
  rescue ActiveRecord::RecordInvalid => e
    redirect_to practice_speaker_path(@speaker), alert: e.record.errors.full_messages.to_sentence
  end

  # A fresh one-time code for the Speaker's app. Shown once, here; an older code stops working.
  def setup_code
    _record, @code = SetupCode.issue!(@speaker, by: current_user)
    AuditEvent.record!("speaker.setup_code", actor: current_user, fellow: @speaker)
    show
    render :show
  end

  # The CLS has shared the archive folder with the Family Liaison (in Google Drive or
  # Dropbox, from the Speaker's computer) and says so here. The app shows it as ticked.
  def liaison_shared
    return redirect_to(practice_speaker_path(@speaker), alert: "Add the Family Liaison first.") if @speaker.liaison_name.blank?
    @speaker.update!(liaison_shared_at: params[:undo].present? ? nil : Time.current)
    AuditEvent.record!("speaker.liaison_shared", actor: current_user, fellow: @speaker, shared: @speaker.liaison_shared_at.present?)
    redirect_to practice_speaker_path(@speaker), notice: @speaker.liaison_shared_at ? "Noted: #{@speaker.liaison_name} can see the archive folder." : "Noted: not shared."
  end

  private

  def speaker_params
    params.require(:fellow).permit(:preferred_name, :given_name, :surname, :convocation_year, :birthdate, :birth_year, :birth_place, :location, :bio,
      :liaison_name, :liaison_email, :liaison_relationship, :liaison_google_account, :addenda_allocated)
  end
end
