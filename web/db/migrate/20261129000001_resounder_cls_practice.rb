# Sondage Resounder, the CLS's side (our recommendation where Stephen hadn't decided):
#   A Certified Legacy Scholar (CLS) is an independent contractor with a practice. They
#   buy recording credits, add their Speakers, give each a one-time setup code for the
#   app, book recordings (a credit is reserved, and spent when the Speaker first presses
#   Record), choose add-ons for a vendor, and allow private addenda.
#   A Licensed Sound Professional (LSP) reviews each recording's audio report and confirms
#   it, or asks for attention; the Speaker's app files that word in the archive.
#   A Family Liaison is named for each Speaker and given access to the archive folder.
class ResounderClsPractice < ActiveRecord::Migration[8.0]
  def change
    change_table :users, bulk: true do |t|
      t.string :phone
      t.string :certification_number          # CLS or LSP
      t.date :certification_expires_on
      t.string :certification_status, null: false, default: "active" # active, lapsed, suspended
    end

    change_table :fellows, bulk: true do |t|
      t.string :location
      t.text :bio
      t.date :birthdate
      t.string :liaison_name
      t.string :liaison_email
      t.string :liaison_relationship
      t.string :liaison_google_account       # the account the archive folder is shared with
      t.datetime :liaison_shared_at           # the CLS confirms the folder is shared
      t.integer :addenda_allocated, null: false, default: 0
    end

    change_table :meetings, bulk: true do |t|
      t.string :accession_type, null: false, default: "voice_capsule" # voice_capsule, season_episode, private_addendum
      t.string :episode                       # a Season episode: one of the Six Frames
      t.integer :number                       # Voice Capsule 01, addendum 03
      t.string :credit_state                  # reserved, spent, released (nil for addenda reserved in bulk)
      t.datetime :recording_started_at        # the Speaker's first Record
      t.datetime :recorded_at
      t.string :ended_reason                  # completed, paused_too_long
      t.text :add_ons_json                    # vendor add-ons the CLS chose: [{ medium, copies }]
      t.text :report_json                     # the audio report from the Speaker's app (no audio)
      t.boolean :lsp_required, null: false, default: true
      t.references :lsp, foreign_key: { to_table: :users }
      t.string :lsp_status                    # waiting, confirmed, needs_attention
      t.text :lsp_note
      t.datetime :lsp_confirmed_at
      t.datetime :lsp_filed_at                # the Speaker's app filed the LSP's word in the archive
      t.datetime :cancelled_at
    end

    # A CLS's recording credits: a ledger, never edited. The balance is the sum.
    create_table :credit_entries do |t|
      t.references :user, null: false, foreign_key: true # the CLS
      t.integer :amount, null: false          # + bought or granted, - reserved, + released
      t.string :kind, null: false             # purchase, grant, reserve, release, spend
      t.references :meeting, foreign_key: true
      t.references :created_by, foreign_key: { to_table: :users }
      t.string :stripe_session_id, index: { unique: true }
      t.string :note
      t.timestamps
    end

    # A one-time code that signs a Speaker's app in (stored as a digest; expires).
    create_table :setup_codes do |t|
      t.references :fellow, null: false, foreign_key: true
      t.references :created_by, foreign_key: { to_table: :users }
      t.string :code_digest, null: false, index: { unique: true }
      t.datetime :expires_at, null: false
      t.datetime :used_at
      t.string :used_by_client
      t.timestamps
    end
  end
end
