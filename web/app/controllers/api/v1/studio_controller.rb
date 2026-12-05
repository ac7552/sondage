# Sondage Studio's dashboards, in one call. The app shows the Speaker's or the CLS's,
# depending on who signed in.
class Api::V1::StudioController < Api::V1::BaseController
  def show
    if current_user.historian?
      render json: cls_dashboard
    elsif current_user.fellow? && current_user.fellow
      render json: speaker_dashboard(current_user.fellow)
    else
      render json: { error: "Sondage Studio is for Speakers and Certified Legacy Scholars." }, status: :forbidden
    end
  end

  private

  def appointment_json(m)
    { id: m.id, scheduled_at: m.scheduled_at&.iso8601, time_zone: m.time_zone || "UTC", speaker: { id: m.fellow_id, name: m.fellow.display_name }, cls: { name: m.host.name }, status: m.status }
  end

  def cassette_json(c)
    { id: c.id, kind: c.kind, episode: c.episode, sitting: c.number, label: c.label, status: c.status, issued_at: c.created_at.iso8601, filed_at: c.filed_at&.iso8601,
      ended_reason: c.ended_reason, metadata_complete: c.metadata_complete? || c.metadata_purged_at.present?, speaker: { id: c.fellow_id, name: c.fellow.display_name } }
  end

  def upcoming(scope) = scope.where(status: "scheduled", cancelled_at: nil).where("scheduled_at > ?", 2.hours.ago).order(:scheduled_at)

  def speaker_dashboard(fellow)
    {
      role: "speaker",
      user: { id: current_user.id, name: current_user.name, email: current_user.email },
      speaker: { name: fellow.display_name, surname: fellow.surname, given: fellow.given_name, liaison: fellow.liaison_name.present? ? { name: fellow.liaison_name, email: fellow.liaison_email, relationship: fellow.liaison_relationship } : nil },
      cls: fellow.historian && { name: fellow.historian.name },
      appointments: upcoming(fellow.interviews.includes(:host, :fellow)).map { |m| appointment_json(m) },
      cassettes_in_hand: fellow.cassettes.in_hand.includes(:fellow).order(:created_at).map { |c| cassette_json(c) },
      filed: fellow.cassettes.filed.includes(:fellow).order(:filed_at).map { |c| cassette_json(c) },
      sitting: { side_minutes: Rails.configuration.x.side_minutes, sides: Rails.configuration.x.sides, pause_limit_seconds: Rails.configuration.x.pause_limit_seconds, destinations_required: Rails.configuration.x.destinations_required }
    }
  end

  def cls_dashboard
    speakers = current_user.practice_speakers.includes(:user, :cassettes).order(:created_at)
    {
      role: "cls",
      user: { id: current_user.id, name: current_user.name, email: current_user.email },
      cls: { name: current_user.name, certification_number: current_user.certification_number, certification_expires_on: current_user.certification_expires_on&.iso8601, degrees: current_user.degrees, certified: current_user.certified? },
      cassettes_in_bank: current_user.credits,
      prices: { one_cents: Cassette::PRICE_CENTS, ten_cents: Cassette::TEN_PRICE_CENTS, online: StripeCheckout.configured? },
      speakers: speakers.map { |s| { id: s.id, name: s.display_name, email: s.user.email, given: s.given_name, surname: s.surname, liaison: s.liaison_name, cassettes_in_hand: s.cassettes.count { |c| c.status == "issued" }, filed: s.cassettes.count { |c| c.status == "filed" } } },
      cassettes: Cassette.where(issued_by: current_user).includes(:fellow).order(created_at: :desc).limit(200).map { |c| cassette_json(c) },
      appointments: upcoming(Meeting.where(host: current_user).includes(:host, :fellow)).map { |m| appointment_json(m) },
      frames: Cassette::FRAMES
    }
  end
end
