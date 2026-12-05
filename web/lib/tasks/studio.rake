namespace :studio do
  desc "Send the interview reminders that are due (run every 5 minutes)"
  task reminders: :environment do
    puts "reminders sent: #{Reminders.send_due!}"
  end
end
