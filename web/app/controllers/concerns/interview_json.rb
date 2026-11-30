# One recording as the Speaker's app sees it (the /me list, and a new addendum).
module InterviewJson
  private

  def interview_json(m, user)
    fellow = m.fellow
    {
      id: m.id, title: m.title, part: m.part, sitting: m.part, parts: fellow.interviews.count, media_type: m.media_type,
      scheduled_at: m.scheduled_at&.iso8601, status: m.status,
      accession_type: m.accession_type, episode: m.episode, number: m.number,
      recorded_at: m.recorded_at&.iso8601, ended_reason: m.ended_reason,
      lsp_status: m.lsp_status, lsp_note: m.lsp_note, lsp_confirmed_at: m.lsp_confirmed_at&.iso8601, lsp_filed: m.lsp_filed_at.present?,
      lsp: m.lsp && { name: m.lsp.name, certification_number: m.lsp.certification_number },
      historian: m.addendum? ? nil : { name: m.host.name, signing_public_key: m.host.signing_public_key },
      capsule: m.capsule && { capsule_id: m.capsule.capsule_uuid, manifest_sha256: m.capsule.manifest_sha256 },
      ice_servers: CallRelay.ice_servers_for(user),
      relay_only: CallRelay.relay_only?
    }
  end
end
