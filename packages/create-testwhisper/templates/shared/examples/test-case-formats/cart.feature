@cart
Feature: Cart

  Background:
    Given I open /shop

  Scenario: Add one item
    When I click "Add to cart" next to "Desk lamp"
    Then the cart shows "1 item"

  Scenario Outline: Add <count> items
    When I set the quantity to <count>
    And I click "Add to cart"
    Then the cart shows "<count> items"

    Examples:
      | count |
      | 2     |
      | 3     |
