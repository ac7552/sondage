# One line of a CLS's cassette ledger (a credit is a cassette). Cassettes are bought
# through Stripe Checkout or granted by Sondage, and leave the ledger when the CLS
# issues one to a Speaker.
class CreditEntry < ApplicationRecord
  # Studio: purchase (Stripe) or grant (Sondage) adds cassettes; issue hands one to a Speaker.
  KINDS = %w[purchase grant issue reserve release spend].freeze
  belongs_to :user
  belongs_to :meeting, optional: true
  belongs_to :created_by, class_name: "User", optional: true

  validates :kind, inclusion: { in: KINDS }
  validates :amount, numericality: { only_integer: true }
  validate { errors.add(:user, "must be a Certified Legacy Scholar") unless user&.historian? }

  before_update { raise ActiveRecord::ReadOnlyRecord, "The credit ledger is never edited" }
  before_destroy { raise ActiveRecord::ReadOnlyRecord, "The credit ledger is never edited" }

  def self.balance_for(user) = where(user:).sum(:amount)

  def label
    { "purchase" => "Bought", "grant" => "Granted by Sondage", "issue" => "Issued to a Speaker", "reserve" => "Reserved", "release" => "Released", "spend" => "Used" }[kind]
  end
end
