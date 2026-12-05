# Sondage Studio's four emails to the Speaker (Stephen's drafts, Dec 2, 2026):
# the appointment, a reminder a day before, a reminder an hour before, and the filing
# confirmation (the Family Liaison gets a copy of that one).
class StudioMailer < ApplicationMailer
  default from: ENV.fetch("STUDIO_MAIL_FROM", "Sondage Studio <studio@sondagestudio.com>")

  def appointment(meeting) = interview_mail(meeting, :appointment, "Your interview with #{meeting.host.name} on #{date_of(meeting)}")
  def reminder_day(meeting) = interview_mail(meeting, :reminder_day, "Your interview is tomorrow")
  def reminder_hour(meeting) = interview_mail(meeting, :reminder_hour, "Your interview is in 1 hour")

  def filed(cassette, started_at:, ended_at:)
    @cassette = cassette
    @fellow = cassette.fellow
    zone = zone_for(cassette.meeting)
    @date = started_at.in_time_zone(zone).strftime("%B %-d, %Y")
    @start = started_at.in_time_zone(zone).strftime("%-l:%M %p")
    @stop = ended_at.in_time_zone(zone).strftime("%-l:%M %p")
    @zone = started_at.in_time_zone(zone).strftime("%Z")
    mail(to: @fellow.user.email, cc: @fellow.liaison_email.presence, subject: "Your recording is filed")
  end

  private

  def interview_mail(meeting, template, subject)
    @meeting = meeting
    @fellow = meeting.fellow
    @cls = meeting.host
    local = meeting.scheduled_at.in_time_zone(zone_for(meeting))
    @date = local.strftime("%A, %B %-d, %Y")
    @time = local.strftime("%-l:%M %p")
    @zone = local.strftime("%Z")
    mail(to: @fellow.user.email, subject:, template_name: template)
  end

  def date_of(meeting) = meeting.scheduled_at.in_time_zone(zone_for(meeting)).strftime("%B %-d")
  def zone_for(meeting) = ActiveSupport::TimeZone[meeting&.time_zone.to_s] || Time.zone
end
