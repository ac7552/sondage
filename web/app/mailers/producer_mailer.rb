# Tells a producer that an order's files are ready to download.
class ProducerMailer < ApplicationMailer
  def files_ready(order)
    @order = order
    mail to: order.producer.email, subject: "Order #{order.id}: files ready for a #{order.medium_name.downcase}"
  end
end
