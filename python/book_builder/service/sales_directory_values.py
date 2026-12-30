"""Signed Sales address book. Only Companion-owned values are writable."""

from datetime import date
from typing import Annotated, Literal

from pydantic import AfterValidator, Field, model_validator

from .api_contract import Digest, Revision, ServiceContext
from .policy_values import Model
from .sales_values import Notes, SalesEnvelope, SalesListQuery, SalesSearch, SalesSummary, ShortText


def _line(value):
    if not value.isprintable() and value:
        raise ValueError("Enter one line")
    return value


Line = Annotated[ShortText, AfterValidator(_line)]
Name = Annotated[Line, Field(min_length=1)]
DirectoryRevision = Literal["0"] | Revision


class SalesCustomerContact(Model):
    name: Name
    role: Line
    email: Line
    phone: Line
    fax: Line


class SalesCustomerAddress(Model):
    label: Name
    purpose: Literal["main", "billing", "shipping", "both"]
    address: Annotated[Notes, Field(min_length=1)]


class SalesCustomerHeader(Model):
    account_number: Name
    customer: Name
    terms: Line
    ship_via: Line


class CustomerAdditions(Model):
    header: SalesCustomerHeader | None
    contacts: Annotated[tuple[SalesCustomerContact, ...], Field(max_length=50)]
    addresses: Annotated[tuple[SalesCustomerAddress, ...], Field(max_length=50)]

    @model_validator(mode="after")
    def distinct_entries(self):
        labels = {" ".join(row.label.casefold().split()) for row in self.addresses}
        people = {tuple(value.casefold() for value in row.model_dump().values()) for row in self.contacts}
        if len(labels) != len(self.addresses) or len(people) != len(self.contacts):
            raise ValueError("Use distinct contacts and address labels")
        return self


class SaveSalesCustomer(CustomerAdditions):
    expected_context: ServiceContext
    expected_generation: Digest
    customer_id: Digest | None
    expected_revision: DirectoryRevision

    @model_validator(mode="after")
    def identity(self):
        if self.customer_id is None and (self.header is None or self.expected_revision != "0"):
            raise ValueError("A new account needs a name and number")
        return self


class SalesCustomerQuery(SalesSearch):
    customer_id: Digest | None = None

    @model_validator(mode="after")
    def exact(self):
        if self.customer_id and (self.query or self.offset):
            raise ValueError("Open one customer without search filters")
        return self


class SalesCustomerSummary(Model):
    customer_id: Digest
    revision: DirectoryRevision
    origin: Literal["imported", "companion"]
    account_number: str
    customer: str
    warning: str
    address_count: int
    contact_count: int


class SalesCustomerProfile(SalesCustomerSummary):
    terms: str
    ship_via: str
    main_address: str
    primary_contact: SalesCustomerContact | None
    contacts: tuple[SalesCustomerContact, ...]
    addresses: tuple[SalesCustomerAddress, ...]
    changed_at: str | None
    changed_by: str | None


class SalesCustomerPage(SalesEnvelope):
    generation_id: Digest
    captured_at: str
    import_available: bool
    total: int
    next_account: str
    items: tuple[SalesCustomerSummary, ...]
    detail: SalesCustomerProfile | None


class SalesCustomerReceipt(SalesEnvelope):
    customer_id: Digest
    revision: Revision


class SalesRegisterQuery(SalesListQuery):
    origin: Literal["all", "companion", "imported"] = "all"


class ImportedSalesOrder(Model):
    order_number: str
    status: Literal["open"] = "open"
    ordered_on: date | None
    customer: str
    customer_po: str
    line_count: int
    due_on: date | None


class SalesRegisterPage(SalesEnvelope):
    generation_id: Digest
    captured_at: str
    total: int
    items: tuple[SalesSummary | ImportedSalesOrder, ...]


DIRECTORY_ROUTES = (
    ("/sales/orders", "searchSalesOrders", SalesRegisterQuery, SalesRegisterPage),
    ("/sales/customers", "searchSalesCustomers", SalesCustomerQuery, SalesCustomerPage),
    ("/sales/save-customer", "saveSalesCustomer", SaveSalesCustomer, SalesCustomerReceipt),
)
