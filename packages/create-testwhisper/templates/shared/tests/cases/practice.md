---
# This file tests the practice form on your own computer, so it works without any website.
baseURL: examples/practice-form.html
allowFormSubmit: true
tags: practice
---

# Book a city tour
1. Open the form
2. Type "Sam Lee" in Full Name
3. Choose "City tour" in Trip
4. Tick "I need a guide"
5. Click Continue
Expected: "Thank you, Sam Lee! Trip: City tour" appears

# Book a boat trip as an expert
- Open the form
- Type "Ana Diaz" in Full Name
- Choose "Boat trip" in Trip
- Choose Expert
- Click Continue
- Check that "Trip: Boat trip" appears

# Book <trip> for <name>
<!-- Runs once for each row of the table, with its values in place of <name> and <trip>. -->
- Open the form
- Type "<name>" in Full Name
- Choose "<trip>" in Trip
- Click Continue
- Check that "Thank you, <name>! Trip: <trip>" appears

| name     | trip      |
|----------|-----------|
| Mia Chen | City tour |
| Raj Iyer | Boat trip |
