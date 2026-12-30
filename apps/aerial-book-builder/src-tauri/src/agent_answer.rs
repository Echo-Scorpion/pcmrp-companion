//! Match the approved query before releasing a response to a process outside Companion.
//! The service and Python connector own model validation. Here any new field must be
//! reviewed before its contents can cross the desktop boundary.
use super::{json, Query, Tool, Value};

fn fields(value: &Value, allowed: &str, array: Option<&str>) -> bool {
    value.as_object().is_some_and(|map| {
        map.len() == allowed.split_whitespace().count() + usize::from(array.is_some())
            && allowed.split_whitespace().all(|key| {
                map.get(key)
                    .is_some_and(|v| !v.is_object() && !v.is_array())
            })
            && array.is_none_or(|key| value[key].is_array())
    })
}

fn rows(value: &Value, name: &str, allowed: &str) -> bool {
    value[name]
        .as_array()
        .is_some_and(|list| list.len() <= 10 && list.iter().all(|item| fields(item, allowed, None)))
}

impl Query {
    pub(super) fn permits_answer(&self, answer: &Value) -> bool {
        let source = &answer["source"];
        let records = &answer["records"];
        if records["tool"] != json!(self.tool) {
            return false;
        }
        let inventory = matches!(
            self.tool,
            Tool::FindInventory
                | Tool::PartDetails
                | Tool::ExplainDemand
                | Tool::WorkOrderComponents
        );
        if inventory {
            if !answer.as_object().is_some_and(|o| o.len() == 3)
                || answer["quantity_basis"] != "inventory units"
                || !fields(
                    source,
                    "generation_id policy_revision business_date last_load is_stale offline",
                    None,
                )
                || self
                    .generation_id
                    .as_ref()
                    .is_some_and(|id| source["generation_id"].as_str() != Some(id.as_str()))
            {
                return false;
            }
        } else if !answer.as_object().is_some_and(|o| o.len() == 2)
            || !fields(source, "observed_at", None)
        {
            return false;
        }
        if let Some(part) = &self.part_number {
            if records["part_number"] != part.to_ascii_uppercase() {
                return false;
            }
        }
        match self.tool {
            Tool::FindInventory =>
                fields(records,"tool screen total truncated",Some("items"))
                && rows(records,"items","part_number description part_type stock_unit on_hand"),
            Tool::PartDetails => fields(records,
                "tool screen part_number description part_type stock_unit on_hand available lead_days lead_source", None),
            Tool::ExplainDemand =>
                fields(records, "tool screen part_number stock_unit system_demand planning_eligible_on_hand allocated_supply inventory_deficit net_needed total truncated", Some("demands"))
                && rows(records, "demands", "demand_id need_by_date stock_unit quantity kind"),
            Tool::WorkOrderComponents =>
                fields(records, "tool screen part_number assembly_stock_unit total truncated", Some("components"))
                && rows(records, "components", "line part_number description stock_unit quantity_per on_hand"),
            Tool::FindProcedures =>
                fields(records,"tool screen truncated",Some("items"))
                && rows(records,"items","procedure_id revision title station"),
            Tool::ProcedureSteps =>
                fields(records,"tool screen procedure_id revision title station language total next_step",Some("steps"))
                && records["procedure_id"].as_str() == self.procedure_id.as_deref()
                && records["revision"].as_str() == self.revision.as_deref()
                && records["steps"][0]["number"] == self.start_step.unwrap_or(1)
                && rows(records,"steps","number title instruction expected warning critical has_media has_check has_link"),
            Tool::SkillsCoverage =>
                fields(records,"tool screen skill_id targets current gaps",None)
                && records["skill_id"].as_str() == self.skill_id.as_deref(),
            Tool::KanbanCard =>
                fields(records,"tool screen card_id version part_number area bin stock_unit trigger refill needs_label",None)
                && records["card_id"].as_str() == self.card_id.as_deref(),
        }
    }
}
