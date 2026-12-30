"""Two private Keycloak realms. Only Keycloak creates and verifies SAML messages."""

import json
import secrets
from dataclasses import dataclass, field
from uuid import uuid4

from pilot_tests.identity_https import HOST
from pilot_tests.test_identity_provider import CLIENT, MFA

SOURCE = "https://" + HOST + "/realms/source"
ISSUER = "https://" + HOST + "/realms/bridge"
CALLBACK = ISSUER + "/broker/office/endpoint"
ENTITY = "urn:example:workplace"
SUBJECT = "urn:oasis:names:tc:SAML:2.0:nameid-format:persistent"


@dataclass(repr=False)
class Person:
    name: str
    subject: str = field(default_factory=lambda: str(uuid4()))
    persistent: str = field(default_factory=lambda: "urn:uuid:" + str(uuid4()))
    password: str = field(default_factory=lambda: secrets.token_urlsafe(30))
    seed: str = field(default_factory=lambda: secrets.token_hex(16))

    def source(self):
        return {
            "username": self.name,
            # Fill the source's required profile fields so sign-in does not
            # pause at Keycloak's Verify Profile action. The broker has its
            # own deliberately different name and address for the same link.
            "firstName": "Synthetic",
            "lastName": "Source",
            "email": self.name + "@source.example.invalid",
            "enabled": True,
            "attributes": {"saml.persistent.name.id.for." + ENTITY: [self.persistent]},
            "credentials": [{"type": "password", "value": self.password, "temporary": False}],
        }

    def account(self):
        credential = {"subType": "totp", "digits": 6, "period": 30, "counter": 0, "algorithm": "HmacSHA256"}
        return {
            "id": self.subject,
            "username": "linked-" + self.name,
            "firstName": "Private",
            "lastName": "Broker",
            "email": self.name + "@bridge.example.invalid",
            "enabled": True,
            "federatedIdentities": [{"identityProvider": "office", "userId": self.persistent, "userName": self.name}],
            "credentials": [
                {
                    "type": "otp",
                    "credentialData": json.dumps(credential),
                    "secretData": json.dumps({"value": self.seed}),
                }
            ],
        }


def keys(pair):
    key, certificate = pair
    return {
        "org.keycloak.keys.KeyProvider": [
            {
                "name": "test-rsa",
                "providerId": "rsa",
                "config": {
                    "priority": ["110"],
                    "active": ["true"],
                    "enabled": ["true"],
                    "algorithm": ["RS256"],
                    "privateKey": [key],
                    "certificate": [certificate],
                },
            },
            {"name": "test-hmac", "providerId": "hmac-generated", "config": {"algorithm": ["HS512"]}},
            {"name": "test-aes", "providerId": "aes-generated"},
        ]
    }


def source_realm(people, source, broker):
    return {
        "realm": "source",
        "enabled": True,
        "sslRequired": "all",
        "components": keys(source),
        "users": [person.source() for person in people],
        "clients": [
            {
                "clientId": ENTITY,
                "enabled": True,
                "protocol": "saml",
                "redirectUris": [CALLBACK],
                "attributes": {
                    "saml_assertion_consumer_url_post": CALLBACK,
                    "saml_name_id_format": "persistent",
                    "saml_force_name_id_format": "true",
                    "saml.force.post.binding": "true",
                    "saml.server.signature": "true",
                    "saml.assertion.signature": "true",
                    "saml.signature.algorithm": "RSA_SHA256",
                    "saml.authnstatement": "true",
                    "saml.client.signature": "true",
                    "saml.signing.certificate": broker[1],
                },
            }
        ],
    }


def oidc(proof):
    return {
        "clientId": CLIENT if proof else CLIENT + "-incomplete",
        "enabled": True,
        "protocol": "openid-connect",
        "publicClient": True,
        "directAccessGrantsEnabled": False,
        "standardFlowEnabled": True,
        "implicitFlowEnabled": False,
        "redirectUris": ["http://127.0.0.1/companion/callback"],
        "attributes": {"pkce.code.challenge.method": "S256", "id.token.signed.response.alg": "RS256"},
        "defaultClientScopes": ["basic", "acr"],
        "protocolMappers": [
            {
                "name": "Authentication method",
                "protocol": "openid-connect",
                "protocolMapper": "oidc-amr-mapper",
                "config": {"id.token.claim": "true", "access.token.claim": "false"},
            }
        ]
        if proof
        else [],
    }


def flow(name, authenticator, config=None):
    entry = {
        "authenticator": authenticator,
        "requirement": "REQUIRED",
        "authenticatorFlow": False,
        "userSetupAllowed": False,
        "priority": 10,
    }
    if config:
        entry["authenticatorConfig"] = config
    return {"alias": name, "providerId": "basic-flow", "topLevel": True, "authenticationExecutions": [entry]}


def broker_realm(people, source, broker):
    return {
        "realm": "bridge",
        "enabled": True,
        "sslRequired": "all",
        "registrationAllowed": False,
        "otpPolicyType": "totp",
        "otpPolicyAlgorithm": "HmacSHA256",
        "attributes": {"acr.loa.map": json.dumps({MFA: 1})},
        "components": keys(broker),
        "clients": [oidc(False), oidc(True)],
        "users": [person.account() for person in people],
        "authenticationFlows": [
            flow("offsite", "identity-provider-redirector", "source realm"),
            flow("linked only", "deny-access-authenticator"),
            flow("verify second factor", "auth-otp-form", "factor reference"),
        ],
        "authenticatorConfig": [
            {"alias": "source realm", "config": {"defaultProvider": "office"}},
            {
                "alias": "factor reference",
                "config": {"default.reference.value": "mfa", "default.reference.maxAge": "60"},
            },
        ],
        "browserFlow": "offsite",
        "identityProviders": [
            {
                "alias": "office",
                "providerId": "saml",
                "enabled": True,
                "trustEmail": False,
                "storeToken": False,
                "firstBrokerLoginFlowAlias": "linked only",
                "postBrokerLoginFlowAlias": "verify second factor",
                "config": {
                    "entityId": ENTITY,
                    "idpEntityId": SOURCE,
                    "singleSignOnServiceUrl": SOURCE + "/protocol/saml",
                    "signingCertificate": source[1],
                    "nameIDPolicyFormat": SUBJECT,
                    "postBindingAuthnRequest": "true",
                    "postBindingResponse": "true",
                    "forceAuthn": "true",
                    "validateSignature": "true",
                    "wantAuthnRequestsSigned": "true",
                    "wantAssertionsSigned": "true",
                    "signatureAlgorithm": "RSA_SHA256",
                    "principalType": "SUBJECT",
                },
            }
        ],
    }
