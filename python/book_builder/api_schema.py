"""OpenAPI model references shared by the typed service surfaces."""


def schema_ref(name):
    return {"$ref": f"#/components/schemas/{name}"}


def json_response(name):
    return {"description": name, "content": {"application/json": {"schema": schema_ref(name)}}}


def schema_components(models):
    schemas = {}
    for model in models:
        schema = model.model_json_schema(ref_template="#/components/schemas/{model}")
        schemas.update(schema.pop("$defs", {}))
        schemas[model.__name__] = schema
    return schemas
