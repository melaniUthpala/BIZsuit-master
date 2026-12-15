from decimal import Decimal as D
from app.services.pricing import PricedLine, price_order

def line(price, qty, rate):
    return PricedLine(key=None, unit_price=D(str(price)), quantity=qty, tax_rate=D(str(rate)))

def test_tax_free_bill_ignores_catalog_tax_rate():
    priced = price_order([line(100, 2, 5)], prices_include_tax=False)
    assert priced.subtotal == D("200.00")
    assert priced.tax == D("0.00")
    assert priced.total == D("200")
    assert priced.tax_breakup == []

def test_tax_free_bill_keeps_menu_price_when_legacy_prices_include_tax_flag_is_set():
    priced = price_order([line(105, 1, 5), line(118, 1, 18)], prices_include_tax=True)
    assert priced.subtotal == D("223.00")
    assert priced.tax == D("0.00")
    assert priced.total == D("223")

def test_round_off_to_nearest_rupee_without_tax():
    priced = price_order([line(99.5, 1, 5)], prices_include_tax=False)
    assert priced.total == D("100")
    assert priced.round_off == D("0.50")

def test_percent_discount_is_applied_without_tax():
    priced = price_order([line(100, 1, 5)], prices_include_tax=False, discount_percent=D("10"))
    assert priced.discount == D("10.00")
    assert priced.tax == D("0.00")
    assert priced.total == D("90")

def test_flat_discount_across_items_with_legacy_tax_rates():
    priced = price_order([line(100, 1, 5), line(100, 1, 18)], prices_include_tax=False, discount_flat=D("20"))
    assert priced.discount == D("20.00")
    assert [l.discount for l in priced.lines] == [D("10.00"), D("10.00")]
    assert priced.tax == D("0.00")
    assert priced.total == D("180")

def test_discount_never_exceeds_subtotal():
    priced = price_order([line(50, 1, 0)], prices_include_tax=False, discount_flat=D("500"))
    assert priced.discount == D("50.00")
    assert priced.total == D("0")

def test_zero_rate_items_are_tax_free_too():
    priced = price_order([line(40, 3, 0)], prices_include_tax=True)
    assert priced.tax == D("0.00")
    assert priced.total == D("120")
