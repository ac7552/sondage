# One line of a CLS's credit ledger. A recording reserves a credit when it's booked and
# spends it when the Speaker first presses Record; cancelling before then releases it.
# Each private addendum the CLS allows reserves one credit too. Credits are bought
# through Stripe Checkout, or granted by Sondage.
class CreditEntry < ApplicationRecord
  KINDS = %w[purchase grant reserve release spend].freeze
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
    { "purchase" => "Bought", "grant" => "Granted by Sondage", "reserve" => "Reserved", "release" => "Released", "spend" => "Used" }[kind]
  end
end
