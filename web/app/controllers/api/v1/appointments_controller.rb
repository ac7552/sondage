# Schedule an interview: a date, a time and a time zone, and nothing more, for up to six
# at a time. The two people settle the date between themselves; Studio records it,
# shows it on both dashboards and emails the Speaker (at once, a day before, an hour before).
class Api::V1::AppointmentsController < Api::V1::BaseController
  before_action { render(json: { error: "Only a Certified Legacy Scholar can schedule interviews." }, status: :forbidden) unless current_user.historian? && current_user.certified? }

  MAX = 6

  def create
    speaker = current_user.practice_speakers.find(params.require(:speaker_id))
    slots = Array(params.require(:slots)).map { |s| s.permit(:date, :time, :time_zone).to_h }
    return render(json: { error: "Schedule between one and #{MAX} interviews at a time." }, status: :unprocessable_entity) unless slots.size.between?(1, MAX)
    made = []
    Meeting.transaction do
      slots.each do |s|
        zone = ActiveSupport::TimeZone[s["time_zone"].to_s]
        raise ActionController::BadRequest, "Unknown time zone: #{s['time_zone']}" unless zone
        at = zone.parse("#{s['date']} #{s['time']}") or raise ActionController::BadRequest, "Not a date and time: #{s['date']} #{s['time']}"
        raise ActionController::BadRequest, "#{s['date']} #{s['time']} has already passed." if at < Time.current
        made << speaker.meetings.create!(host: current_user, kind: "interview", media_type: "audio", title: "Interview with #{speaker.display_name}", scheduled_at: at, time_zone: zone.tzinfo.name)
      end
    end
    made.each do |m|
      StudioMailer.appointment(m).deliver_later
      m.update_columns(scheduled_email_at: Time.current)
      AuditEvent.record!("appointment.scheduled", actor: current_user, fellow: speaker, subject: m)
    end
    render json: { appointments: made.map { |m| { id: m.id, scheduled_at: m.scheduled_at.iso8601, time_zone: m.time_zone } } }, status: :created
  end

  def destroy
    m = Meeting.where(host: current_user, status: "scheduled").find(params[:id])
    m.update!(cancelled_at: Time.current, status: "completed")
    AuditEvent.record!("appointment.cancelled", actor: current_user, fellow: m.fellow, subject: m)
    render json: { ok: true }
  end
end
