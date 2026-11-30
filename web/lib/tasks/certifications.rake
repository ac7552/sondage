# Run daily: a CLS or LSP whose certification has passed its date is marked lapsed, and
# can't work until Sondage renews it. (bin/rails certifications:expire)
namespace :certifications do
  desc "Mark lapsed certifications"
  task expire: :environment do
    lapsed = User.where(role: %w[historian lsp], certification_status: "active").where(certification_expires_on: ...Date.current)
    lapsed.find_each do |u|
      u.update!(certification_status: "lapsed")
      AuditEvent.record!("certification.lapsed", actor: nil, subject: u)
      puts "lapsed: #{u.email}"
    end
  end
end
