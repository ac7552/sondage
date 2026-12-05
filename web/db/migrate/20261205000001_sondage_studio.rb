# Sondage Studio (Stephen's response of Dec 2, 2026):
#   The CLS buys cassettes ($50 each, or ten for $400) and issues one to a Speaker; the
#   Speaker can only record with a cassette in hand. Every recording uses one cassette.
#   The CLS fills one metadata form per cassette. Interviews are scheduled with a date,
#   a time and a time zone; Studio emails the Speaker at once, a day before and an hour
#   before.
class SondageStudio < ActiveRecord::Migration[8.0]
  def change
    create_table :cassettes do |t|
      t.references :fellow, null: false, foreign_key: true              # the Speaker it was issued to
      t.references :issued_by, null: false, foreign_key: { to_table: :users } # the CLS
      t.references :meeting, foreign_key: true                           # the interview it was used in (none for a Solo addendum)
      t.string :kind, null: false                                        # capsule, season, solo
      t.string :episode                                                  # a Season chapter: one of the Six Frames
      t.integer :number, null: false                                     # Sitting nn within its kind
      t.string :status, null: false, default: "issued"                   # issued, recording, filed
      t.datetime :started_at
      t.datetime :ended_at
      t.datetime :filed_at
      t.string :ended_reason                                             # completed, stopped_early
      t.string :report_verdict
      # Establish Metadata (one form per cassette). The Speaker's details are deleted
      # from Sondage once the cassette is filed in the Speaker's archive.
      t.date :speaker_birthdate
      t.string :speaker_location
      t.text :speaker_biography
      t.string :cls_name
      t.string :cls_certification_number
      t.date :cls_certification_expires_on
      t.string :cls_degrees
      t.datetime :metadata_completed_at
      t.datetime :metadata_purged_at
      t.timestamps
    end
    add_index :cassettes, %i[fellow_id kind number], unique: true

    change_table :meetings, bulk: true do |t|
      t.string :time_zone                     # the time zone the CLS scheduled it in
      t.datetime :scheduled_email_at
      t.datetime :reminded_day_at
      t.datetime :reminded_hour_at
    end

    add_column :users, :degrees, :string       # a CLS's higher-education degrees (MA, PhD, MFA…)
  end
end
