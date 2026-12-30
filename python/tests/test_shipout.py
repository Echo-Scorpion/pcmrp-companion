from pcmrp.shipout import is_shipout


def test_shipout_in_description():
    assert is_shipout("SHIPOUT, HARDWARE KIT") is True


def test_kit_so():
    assert is_shipout("KIT, S/O HARDWARE") is True


def test_manual_instruction():
    assert is_shipout("MANUAL, OPERATORS") is True


def test_manual_rotator_not_shipout():
    assert is_shipout("MANUAL ROTATOR") is False


def test_manual_override_not_shipout():
    assert is_shipout("MANUAL OVERRIDE VALVE") is False


def test_cover_basket():
    assert is_shipout("COVER, BSKT UPPER") is True


def test_cover_turret_not_shipout():
    assert is_shipout("COVER, TURRET") is False


def test_cover_gear_not_shipout():
    assert is_shipout("COVER, GEAR BOX") is False


def test_regular_part():
    assert is_shipout("BOLT 1/2-13 X 2") is False


def test_paint_not_shipout():
    assert is_shipout("UTEM White") is False


def test_case_insensitive():
    assert is_shipout("shipout kit") is True
