import os
from playwright.sync_api import sync_playwright, expect

with sync_playwright() as pw:
    browser = pw.chromium.launch()
    page = browser.new_page()
    assert page.goto(os.environ["SITE"]).status == 200
    for source, count in [("value === NaN;", 1), ("Number.isNaN(value)", 0)]:
        page.locator("textarea").fill(source)
        with page.expect_response("**/api/review") as review:
            page.locator("button").click()
        assert review.value.status == 200
        expect(page.locator("article")).to_have_count(count)
        expect(page.locator("[role=status]")).to_have_text(f"{count} findings.")
    browser.close()
