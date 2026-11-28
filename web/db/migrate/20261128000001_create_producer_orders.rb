# A record, cassette or VHS tape of one Sitting, made by a producer. Sondage holds the
# order and, while the producer needs it, the link the Senior Fellow's app shared.
# Never the recording itself.
class CreateProducerOrders < ActiveRecord::Migration[8.0]
  def change
    create_table :producer_orders do |t|
      t.references :fellow, null: false, foreign_key: true
      t.references :meeting, null: false, foreign_key: true # the Sitting
      t.references :producer, null: false, foreign_key: { to_table: :users }
      t.references :ordered_by, foreign_key: { to_table: :users }
      t.string :medium, null: false # vinyl, cassette or vhs
      t.integer :copies, null: false, default: 1
      t.text :ship_to
      t.text :notes
      t.string :status, null: false, default: "ordered"
      t.string :share_url
      t.string :folder
      t.text :files_json
      t.datetime :files_sent_at
      t.datetime :received_at
      t.datetime :link_removed_at
      t.datetime :made_at
      t.datetime :shipped_at
      t.datetime :files_deleted_at
      t.timestamps
    end
  end
end
