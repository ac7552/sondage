# A one-time setup code for a Speaker's app: eight letters and digits, read out or
# printed on a card (ABCD-2345). Only a digest is kept. It works once, for 14 days.
class SetupCode < ApplicationRecord
  ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789".chars.freeze # no 0/O, 1/I/L
  LIFETIME = 14.days

  belongs_to :fellow
  belongs_to :created_by, class_name: "User", optional: true

  def self.normalize(code) = code.to_s.upcase.gsub(/[^A-Z0-9]/, "")
  def self.digest(code) = Digest::SHA256.hexdigest("setup-code:#{normalize(code)}")

  # Returns [record, the code to show once].
  def self.issue!(fellow, by:)
    where(fellow:, used_at: nil).update_all(expires_at: Time.current) # an older code stops working
    code = Array.new(8) { ALPHABET[SecureRandom.random_number(ALPHABET.size)] }.join
    [ create!(fellow:, created_by: by, code_digest: digest(code), expires_at: LIFETIME.from_now), "#{code[0, 4]}-#{code[4, 4]}" ]
  end

  def self.redeem(code)
    rec = find_by(code_digest: digest(code))
    return nil unless rec && rec.used_at.nil? && rec.expires_at.future?
    rec
  end

  def usable? = used_at.nil? && expires_at.future?
end
