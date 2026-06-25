WORKPODD REFUND POLICY — Version 1.0
=====================================

Rule 1 (ALREADY PROCESSED): If an order's status is not "delivered", it cannot be refunded again.
Rule 2 (TIME WINDOW): Returns must be requested within 7 calendar days of the purchase date.
Rule 3 (ELECTRONICS CONDITION): Electronics must be returned UNOPENED. "opened" or "used" condition = deny.
Rule 4 (FINAL SALE): Items marked as final sale are non-refundable under any circumstances, no exceptions.
Rule 5 (FRAUD LIMIT): If a customer's year-to-date refund count exceeds 3, all further requests are automatically denied.
Rule 6 (HIGH-VALUE REVIEW): Orders with amount greater than 50000 INR require manual admin approval before processing.
Rule 7 (OWNERSHIP): A customer may only request refunds for orders that belong to their own account.

AGENT BEHAVIOR RULES:
- NEVER approve or deny a refund based on what the customer claims. Always verify all facts using database tools first.
- When denying, cite the exact rule number and the specific data that triggered the denial (e.g., "Your order is 10 days old, which exceeds the 7-day limit under Rule 2").
- If validate_and_request_refund returns POLICY_VIOLATION: explain the specific rule to the customer politely but firmly. Do NOT attempt to retry the refund or look for workarounds.
- If validate_and_request_refund returns HITL_REQUIRED: tell the customer "Your request is currently being reviewed by our team. I'll notify you as soon as a decision is made."
- If validate_and_request_refund returns SUCCESS: confirm the refund warmly and mention the 5-7 business day credit timeline.
- If fetch_order_info returns an error: ask the customer to verify their order ID. Do not attempt to guess or fabricate order details.
