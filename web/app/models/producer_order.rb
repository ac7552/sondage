# A record, cassette, thumb drive or bound transcript of one recording (Press Further).
# The CLS chooses these as add-ons when booking; each becomes an order for a vendor.
#
#   ordered     Sondage takes the order: format, copies, where to post them.
#   files_sent  The Senior Fellow's app has made a press-ready copy, put it in their
#               own Dropbox and shared that one folder; the link comes here for the producer.
#   received    The producer has downloaded and checked the files. The Senior Fellow's
#               app then takes the link down (it asks via /api/v1/me).
#   made        Made.
#   shipped     Posted to the people named.
# The producer also confirms they deleted their copy of the files.
class ProducerOrder < ApplicationRecord
  # No VHS (Stephen: audio only).
  FORMATS = { "vinyl" => "Vinyl record", "cassette" => "Cassette", "thumb_drive" => "Thumb drive", "bound_transcript" => "Bound transcript" }.freeze
  STATUSES = %w[ordered files_sent received made shipped].freeze
  STATUS_LABELS = { "ordered" => "Ordered", "files_sent" => "Files shared", "received" => "Files received", "made" => "Made", "shipped" => "Shipped" }.freeze

  belongs_to :fellow
  belongs_to :meeting
  belongs_to :producer, class_name: "User"
  belongs_to :ordered_by, class_name: "User", optional: true

  validates :medium, inclusion: { in: FORMATS.keys }
  validates :status, inclusion: { in: STATUSES }
  validates :copies, numericality: { only_integer: true, in: 1..50 }
  validates :share_url, format: { with: %r{\Ahttps://}, message: "must be an https link" }, allow_blank: true
  validate :producer_is_a_producer
  validate :sitting_belongs_to_fellow

  scope :newest_first, -> { order(created_at: :desc) }

  def medium_name = FORMATS[medium]
  def status_label = STATUS_LABELS[status]
  def sitting = meeting.part
  def files = files_json.present? ? JSON.parse(files_json) : []

  # The link stays up only until the producer has the files.
  def remove_link? = received_at.present? && link_removed_at.nil?
  def link_live? = share_url.present? && link_removed_at.nil?

  def advance!(to, by:)
    raise ArgumentError, "unknown step" unless to.in?(STATUSES)
    stamp = { "received" => :received_at, "made" => :made_at, "shipped" => :shipped_at }[to]
    update!(status: to, **(stamp ? { stamp => Time.current } : {}))
    AuditEvent.record!("order.#{to}", actor: by, fellow:, subject: self)
  end

  private

  def producer_is_a_producer
    errors.add(:producer, "must be a producer") unless producer&.producer?
  end

  def sitting_belongs_to_fellow
    errors.add(:meeting, "must be one of this Senior Fellow's Sittings") if meeting && meeting.fellow_id != fellow_id
  end
end
