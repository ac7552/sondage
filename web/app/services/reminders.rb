# Studio's reminder emails, sent by a sweep that runs every few minutes
# (bin/rails studio:reminders, on a schedule): a day before and an hour before each
# scheduled interview. Each is sent once; a rescheduled interview is reminded afresh.
module Reminders
  def self.send_due!(now: Time.current)
    sent = 0
    due = Meeting.where(status: "scheduled", cancelled_at: nil).where.not(scheduled_at: nil).where(scheduled_at: now..(now + 25.hours)).includes(:fellow, :host)
    due.find_each do |m|
      next unless m.fellow&.user
      if m.reminded_day_at.nil? && m.scheduled_at <= now + 24.hours && m.scheduled_at > now + 1.hour
        StudioMailer.reminder_day(m).deliver_now
        m.update_columns(reminded_day_at: now)
        sent += 1
      end
      if m.reminded_hour_at.nil? && m.scheduled_at <= now + 1.hour && m.scheduled_at > now
        StudioMailer.reminder_hour(m).deliver_now
        m.update_columns(reminded_hour_at: now, reminded_day_at: m.reminded_day_at || now)
        sent += 1
      end
    end
    sent
  end
end
