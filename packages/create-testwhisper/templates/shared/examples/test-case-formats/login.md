---
baseURL: https://staging.example.com
allowFormSubmit: true
---
<!-- Comments like this are skipped -->
# Log in with a good password
1. Open /login
2. Type "demo" in Username
3. Type the secret TEST_PASSWORD in Password
4. Click "Sign in"
Expected: "Welcome, demo" appears

# Wrong password shows an error @negative
- Open /login
- Type "demo" in Username
- Type "nope" in Password
- Click "Sign in"
- Check that "Wrong password" appears
