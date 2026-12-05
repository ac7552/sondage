class Fellow < ApplicationRecord
  has_many :producer_orders, dependent: :destroy
  STAGES = %w[intake ten_by_ten refining interview delivered].freeze
  STAGE_LABELS = {
    "intake" => "Intake", "ten_by_ten" => "10x10 session", "refining" => "Refining the profile",
    "interview" => "Ready for interview", "delivered" => "Capsule delivered"
  }.freeze

  belongs_to :user
  belongs_to :admin, class_name: "User", optional: true
  belongs_to :historian, class_name: "User", optional: true # the matched historian
  has_many :intake_answers, dependent: :destroy
  has_many :eras, -> { order(:start_year) }, dependent: :destroy
  has_many :events, -> { order(:year, :month) }, dependent: :destroy
  has_many :items, dependent: :destroy
  has_many :ten_by_ten_lists, -> { order(:position) }, dependent: :destroy
  has_many :meetings, -> { order(:scheduled_at) }, dependent: :destroy
  has_many :capsules, dependent: :restrict_with_error
  has_many :timeline_versions, -> { order(:created_at) }, dependent: :restrict_with_error
  has_many :audit_events # append-only; a Fellow with history cannot be deleted
  has_many :safety_contacts, -> { order(:role, :id) }, dependent: :destroy
  has_many :recoveries, -> { order(created_at: :desc) }, dependent: :destroy
  has_many :journal_entries, dependent: :destroy
  has_many :journal_prompts, -> { order(:created_at) }, dependent: :destroy
  has_many :match_interests, dependent: :destroy
  has_many :inheritance_claims, -> { order(created_at: :desc) }, dependent: :destroy

  # Sondage's own safety copy. Useless alone; encrypted at rest.
  encrypts :sondage_share

  validates :stage, inclusion: { in: STAGES }
  validates :age_recipient, format: { with: /\Aage1[0-9a-z]{58}\z/ }, allow_nil: true
  delegate :name, :email, to: :user

  validates :match_intro, length: { maximum: 1500 }
  validates :convocation_year, numericality: { only_integer: true, in: 2000..2200 }, allow_nil: true
  validates :addenda_allocated, numericality: { only_integer: true, in: 0..50 }
  validates :liaison_email, format: { with: URI::MailTo::EMAIL_REGEXP }, allow_blank: true
  validate { errors.add(:historian, "must be a historian") if historian && !historian.historian? }

  # What a historian sees before a match: no intake answers, no contact details.
  def match_card
    {
      id:, first_name: display_name.split.first, birth_decade: birth_year && "#{birth_year / 10 * 10}s",
      birth_place:, languages: languages.to_s.split(",").map(&:strip).reject(&:blank?), intro: match_intro
    }
  end

  def deceased? = deceased_at.present?
  has_many :cassettes, dependent: :restrict_with_error

  # Resounder: the Family Liaison can see the archive folder (the CLS shares it and says so).
  def liaison = liaison_name.present? ? { name: liaison_name, relationship: liaison_relationship, shared_at: liaison_shared_at&.iso8601 } : nil
  def addenda = interviews.where(accession_type: "private_addendum").where(cancelled_at: nil)
  def addenda_left = [ addenda_allocated.to_i - addenda.count, 0 ].max
  def next_number(type) = interviews.where(accession_type: type).maximum(:number).to_i + 1
  def heirs = safety_contacts.where(heir: true)

  def display_name = preferred_name.presence || user.name

  # The Season key that starts every file name, e.g. "2027-alvarez-maria".
  # Lowercase letters, digits and hyphens only; accents are dropped (Núñez -> nunez).
  def season_key
    return nil unless convocation_year && surname.present? && given_name.present?
    [ convocation_year, Fellow.slug(surname), Fellow.slug(given_name) ].join("-")
  end

  def self.slug(text)
    I18n.transliterate(text.to_s).downcase.gsub(/[^a-z0-9]+/, "-").gsub(/\A-+|-+\z/, "")
  end

  def season
    { key: season_key, given_name:, surname:, convocation_year: }
  end
  def stage_label = STAGE_LABELS.fetch(stage, stage.humanize)
  def stage_index = STAGES.index(stage)
  def interviews = meetings.where(kind: "interview")

  def era_for(year)
    return if year.nil?
    eras.find { |e| year >= e.start_year && (e.end_year.nil? || year <= e.end_year) }
  end

  def ensure_ten_by_ten_lists!
    TenByTenList::CATEGORIES.each_with_index do |(category, title, prompt), i|
      ten_by_ten_lists.find_or_create_by!(category:) { |l| l.title = title; l.prompt = prompt; l.position = i }
    end
  end
end
