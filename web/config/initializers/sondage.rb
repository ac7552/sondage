# Call servers (STUN, and the TURN relay for homes that can't connect directly)
# are made per person in app/models/call_relay.rb, with short-lived relay passwords.

# How long after a recovery request Sondage may release its own safety copy.
# The Fellow and family are emailed straight away, so this is their window to object.
Rails.application.config.x.recovery_wait_hours = ENV.fetch("RECOVERY_WAIT_HOURS", Rails.env.production? ? 72 : 0).to_f

# Where the desktop app is downloaded from. By default, the newest GitHub release:
# .github/workflows/release.yml builds the installers and attaches them under these
# names, and GitHub's /releases/latest/download/ always points at the newest one.
# Override all three with DESKTOP_DOWNLOAD_BASE (e.g. your own storage), or one at a
# time with DESKTOP_MAC_URL and the like.
desktop_base = ENV.fetch("DESKTOP_DOWNLOAD_BASE", "https://github.com/ac7552/sondage/releases/latest/download").chomp("/")
Rails.application.config.x.desktop_downloads = {
  mac: ENV.fetch("DESKTOP_MAC_URL", "#{desktop_base}/Sondage-mac.dmg"),
  windows: ENV.fetch("DESKTOP_WINDOWS_URL", "#{desktop_base}/Sondage-windows.exe"),
  linux: ENV.fetch("DESKTOP_LINUX_URL", "#{desktop_base}/Sondage-linux.AppImage")
}
# A Sitting is made like a cassette (or an LP): sides of up to 22 minutes each, with a
# pause between. Stephen's first version: two sides. SIDE_MINUTES can be shortened
# for a demo or a test (it may be a fraction, e.g. 0.25 for fifteen seconds).
Rails.application.config.x.side_minutes = ENV.fetch("SIDE_MINUTES", 22).to_f
Rails.application.config.x.sides = ENV.fetch("SIDES", 2).to_i.clamp(1, 4)
Rails.application.config.x.sitting_minutes = Rails.application.config.x.side_minutes * Rails.application.config.x.sides

# The Dropbox app the desktop app connects with (a public "app key", not a secret).
# Each Senior Fellow connects their own Dropbox; Sondage holds no token.
Rails.application.config.x.dropbox_app_key = ENV["DROPBOX_APP_KEY"].presence

# Shown on the download page when set, e.g. "0.1.0".
Rails.application.config.x.desktop_version = ENV["DESKTOP_VERSION"].presence

# Resounder (our recommendations, each settable):
# A pause longer than this ends the cassette there, kept as an unfinished cassette.
Rails.application.config.x.pause_limit_seconds = ENV.fetch("PAUSE_LIMIT_SECONDS", 600).to_i
# How many places must hold the archive before the Speaker can record.
Rails.application.config.x.destinations_required = ENV.fetch("DESTINATIONS_REQUIRED", 3).to_i
# Recording credits: bought through Stripe Checkout (a Price for one credit; the CLS
# chooses how many). Without these set, Sondage grants credits by hand.
Rails.application.config.x.stripe_secret_key = ENV["STRIPE_SECRET_KEY"].presence
Rails.application.config.x.stripe_price_id = ENV["STRIPE_PRICE_ID"].presence
Rails.application.config.x.stripe_webhook_secret = ENV["STRIPE_WEBHOOK_SECRET"].presence
# Press Further: information only, shown in the Speaker's app. A placeholder until
# Stephen names the partners.
Rails.application.config.x.partners = [
  { makes: "A vinyl record", blurb: "One side of the record for each side of the cassette.", name: nil },
  { makes: "A cassette", blurb: "A real tape, duplicated in real time.", name: nil },
  { makes: "A thumb drive", blurb: "The record-ready files and their record, to keep in a drawer.", name: nil },
  { makes: "A bound transcript", blurb: "Every word, typed by a person and bound as a book.", name: nil }
]
