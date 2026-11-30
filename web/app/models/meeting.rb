class Meeting < ApplicationRecord
  KINDS = { "ten_by_ten" => "10x10 session", "interview" => "Interview" }.freeze
  # Resounder: what a recording is. Every one is 44 minutes, 22 a side.
  ACCESSION_TYPES = { "voice_capsule" => "Voice Capsule", "season_episode" => "Season episode", "private_addendum" => "Private addendum" }.freeze
  FRAMES = %w[habitus formation vocation avocation kinship contemplation].freeze
  LSP_STATUSES = %w[waiting confirmed needs_attention].freeze

  belongs_to :fellow
  belongs_to :host, class_name: "User"
  belongs_to :lsp, class_name: "User", optional: true
  has_one :capsule, dependent: :restrict_with_error
  has_many :producer_orders, dependent: :restrict_with_error

  validates :title, presence: true
  validates :kind, inclusion: { in: KINDS.keys }
  validates :media_type, inclusion: { in: %w[audio video] }
  validates :status, inclusion: { in: %w[scheduled in_progress sealed completed] }
  validates :accession_type, inclusion: { in: ACCESSION_TYPES.keys }
  validates :episode, inclusion: { in: FRAMES }, if: -> { accession_type == "season_episode" }
  validates :lsp_status, inclusion: { in: LSP_STATUSES }, allow_nil: true
  validate { errors.add(:lsp, "must be a Licensed Sound Professional") if lsp && !lsp.lsp? }
  validate :host_has_the_right_role

  scope :interviews, -> { where(kind: "interview") }

  # An interview can be a series: shorter sessions are easier on older people.
  # Each part is recorded and sealed on its own, and can never be changed.
  before_validation(on: :create) { self.part ||= fellow.interviews.maximum(:part).to_i + 1 if interview? && fellow }
  validates :part, numericality: { only_integer: true, greater_than: 0 }, allow_nil: true
  # Voice Capsules and addenda are numbered in order, each kind on its own (our
  # recommendation; a Season episode is named for its frame instead).
  before_validation(on: :create) { self.number ||= fellow.next_number(accession_type) if interview? && fellow && accession_type != "season_episode" }

  def part_label = interview? && part ? "Part #{part}" : nil

  # "Voice Capsule 01", "Season episode · Formation", "Private addendum 02".
  def recording_label
    case accession_type
    when "season_episode" then "Season episode · #{episode.to_s.capitalize}"
    when "private_addendum" then "Private addendum #{format('%02d', number || 1)}"
    else "Voice Capsule #{format('%02d', number || 1)}"
    end
  end
  def addendum? = accession_type == "private_addendum"
  def started? = recording_started_at.present?
  def cancelled? = cancelled_at.present?
  def add_ons = add_ons_json.present? ? JSON.parse(add_ons_json) : []
  def report = report_json.present? ? JSON.parse(report_json) : nil

  def interview? = kind == "interview"
  def sealed? = status == "sealed"
  def participant?(user) = user && (user.id == host_id || user.id == fellow.user_id)

  private

  def host_has_the_right_role
    return unless host
    errors.add(:host, "must be a historian") if interview? && !host.historian?
    errors.add(:host, "must be an admin") if kind == "ten_by_ten" && !host.admin?
  end
end
