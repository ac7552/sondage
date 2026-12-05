# One cassette: one recording, 44 minutes in two sides of 22. The CLS buys cassettes
# (credits) and issues one to a Speaker once the two have agreed to work together; for
# a Solo addendum, after talking about what the Speaker wants to record. The Speaker
# can only press Record with a cassette in hand. Any use costs the whole cassette, even
# if it's stopped early.
class Cassette < ApplicationRecord
  KINDS = { "capsule" => "Voice Capsule", "season" => "Season", "solo" => "Solo addendum" }.freeze
  FRAMES = %w[habitus formation vocation avocation kinship contemplation].freeze
  STATUSES = %w[issued recording filed].freeze
  PRICE_CENTS = 5_000          # one cassette
  TEN_PRICE_CENTS = 40_000     # ten cassettes

  belongs_to :fellow
  belongs_to :issued_by, class_name: "User"
  belongs_to :meeting, optional: true
  has_one_attached :technical_manifest

  validates :kind, inclusion: { in: KINDS.keys }
  validates :episode, inclusion: { in: FRAMES }, if: -> { kind == "season" }
  validates :status, inclusion: { in: STATUSES }
  validates :number, numericality: { only_integer: true, in: 1..99 }
  validate { errors.add(:issued_by, "must be a Certified Legacy Scholar") unless issued_by&.historian? }

  before_validation(on: :create) { self.number ||= fellow.cassettes.where(kind:).maximum(:number).to_i + 1 if fellow }

  scope :in_hand, -> { where(status: "issued") }
  scope :filed, -> { where(status: "filed") }

  # The price of n cassettes: tens at $400, the rest at $50.
  def self.price_cents(n) = (n.to_i / 10) * TEN_PRICE_CENTS + (n.to_i % 10) * PRICE_CENTS

  def label = "#{KINDS[kind]}#{" · #{episode.capitalize}" if kind == 'season'}, Sitting #{format('%02d', number)}"
  def solo? = kind == "solo"

  METADATA_FIELDS = %i[speaker_birthdate speaker_location speaker_biography cls_name cls_certification_number cls_certification_expires_on cls_degrees].freeze
  def metadata_complete? = METADATA_FIELDS.all? { |f| self[f].present? } && technical_manifest.attached?

  # What the Speaker's app files in 03-records (and the PDF in 01-documentation).
  def metadata_fields
    {
      cassette: label,
      kind: KINDS[kind],
      episode:,
      sitting: number,
      speaker: { name: fellow.display_name, date_of_birth: speaker_birthdate&.iso8601, location_during_interview: speaker_location, biography: speaker_biography },
      cls: solo? ? { issued_by: cls_name, note: "A Solo addendum: the CLS issued this cassette after talking with the Speaker about what they wanted to record, and took no part in the recording." }.merge(cls_fields) : cls_fields,
      completed_at: metadata_completed_at&.iso8601
    }
  end

  def cls_fields = { name: cls_name, certification_number: cls_certification_number, certification_expires: cls_certification_expires_on&.iso8601, degrees: cls_degrees }

  # Once the cassette is filed in the Speaker's archive, Sondage keeps none of the
  # Speaker's details or the PDF: the archive has them.
  def purge_metadata!
    technical_manifest.purge if technical_manifest.attached?
    update!(speaker_birthdate: nil, speaker_location: nil, speaker_biography: nil, metadata_purged_at: Time.current)
  end
end
