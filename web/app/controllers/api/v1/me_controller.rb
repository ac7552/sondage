class Api::V1::MeController < Api::V1::BaseController
  include InterviewJson

  def show
    user = current_user
    fellow = user.fellow
    interviews = fellow ? fellow.interviews.includes(:host, :capsule, :lsp).where.not(status: "completed").where(cancelled_at: nil).order(:scheduled_at, :id) : []
    render json: {
      user: { id: user.id, name: user.name, email: user.email, role: user.role },
      features: Feature.enabled,
      sitting: { minutes: Rails.configuration.x.sitting_minutes, side_minutes: Rails.configuration.x.side_minutes, sides: Rails.configuration.x.sides,
                 pause_limit_seconds: Rails.configuration.x.pause_limit_seconds, destinations_required: Rails.configuration.x.destinations_required },
      storage: { dropbox_app_key: Rails.configuration.x.dropbox_app_key },
      partners: Rails.configuration.x.partners,
      # Vendor orders, once their recording is filed. The app sends each by itself; the
      # link is sent back only when it's time to take it down.
      orders: (Feature.enabled?(:producer_orders) && fellow ? fellow.producer_orders.includes(:producer, :meeting).newest_first.select { |o| o.meeting.sealed? }.map { |o|
        m = o.meeting
        { id: o.id, format: o.medium, copies: o.copies, sitting: o.sitting, accession_type: m.accession_type, episode: m.episode, number: m.number,
          status: o.status, producer: { name: o.producer.name }, remove_link: o.remove_link?, share_url: (o.share_url if o.remove_link?) }
      } : []),
      fellow: fellow && {
        id: fellow.id, name: fellow.display_name, stage: fellow.stage, season: fellow.season, signing_public_key: user.signing_public_key, age_recipient: fellow.age_recipient,
        liaison: fellow.liaison, addenda: { allocated: fellow.addenda_allocated, used: fellow.addenda.count },
        safety_contacts: fellow.safety_contacts.map { |c| { id: c.id, name: c.name, email: c.email, role: c.role, heir: c.heir } },
        pending_recovery_id: fellow.recoveries.pending.first&.id,
        historian: fellow.historian&.name,
        journal_prompts_waiting: fellow.journal_prompts.waiting.count,
        next_journal_prompt: fellow.journal_prompts.waiting.includes(:author).first&.then { |p| { text: p.text, from: p.author.name } },
        journal_entries_count: fellow.journal_entries.count,
        # The newest page, for the notebook on the home screen. Only ever sent to the Fellow.
        last_journal_entry: fellow.journal_entries.newest_first.first&.then { |e| { written_on: e.written_on.iso8601, body: e.body.to_s.first(600), voice: e.voice.attached? } }
      },
      interviews: interviews.map { |m| interview_json(m, user) }
    }
  end
end
