//! Opt-in test transport. The parent process signs the actual validated body
//! against its own transient service fixture. No enrollment or network access.
use super::*;
use std::io::{self, Write};

fn emit(message: Value) {
    let mut stdout = io::stdout().lock();
    // The harness can write the test name without a trailing newline.
    writeln!(stdout, "\n@pilot {message}").unwrap();
    stdout.flush().unwrap();
}

fn receive() -> Value {
    let mut line = String::new();
    assert_ne!(
        io::stdin().read_line(&mut line).unwrap(),
        0,
        "parent closed input"
    );
    serde_json::from_str(&line).unwrap()
}

struct SignedFixture;

impl Transport for SignedFixture {
    fn send(&self, request: Request) -> Result<Reply, Error> {
        request.validate_for(crate::Surface::Companion).unwrap();
        emit(json!({"request":{
            "path":request.path, "method":request.method, "contract":request.contract,
            "body":request.body, "content_type":request.content_type,
            "cursor":request.cursor, "command_id":request.command_id
        }}));
        let answer = receive();
        if answer["lost"] == true {
            return Err(Error::Unavailable);
        }
        Ok(Reply {
            status: parse(&answer["status"])?,
            headers: BTreeMap::new(),
            body_base64: parse(&answer["body_base64"])?,
        })
    }
}

fn parse<T: DeserializeOwned>(input: &Value) -> Result<T, Error> {
    serde_json::from_value(input.clone()).map_err(|_| Error::InvalidInput)
}

enum Proposal {
    Initial(Prepared),
    Revision(PreparedRevision),
}

fn run(api: &Integration, current: &mut Option<Proposal>, msg: Value) -> Result<Value, Error> {
    match msg["op"].as_str().ok_or(Error::InvalidInput)? {
        "initial" => {
            *current = None;
            let plan = api.prepare(parse(&msg["change"])?)?;
            let result =
                json!({"before":null,"change":plan.change(),"command_id":plan.command_id()});
            *current = Some(Proposal::Initial(plan));
            Ok(result)
        }
        "prepare" => {
            *current = None;
            let plan = api.prepare_revision(parse(&msg["change"])?)?;
            let result = json!({"before":plan.before(),"change":plan.change(),"command_id":plan.command_id()});
            *current = Some(Proposal::Revision(plan));
            Ok(result)
        }
        "submit" => {
            let result = match current.as_ref().ok_or(Error::InvalidInput)? {
                Proposal::Initial(plan) => api.submit_reviewed(plan)?,
                Proposal::Revision(plan) => api.submit_reviewed_revision(plan)?,
            };
            Ok(
                json!({"outcome":result.outcome,"reference":result.reference,"revision":result.revision}),
            )
        }
        "people" => Ok(json!(api.people(&parse(&msg["filter"])?)?)),
        "training_records" => Ok(json!(api.training_records(&parse(&msg["filter"])?)?)),
        "procedure_attachment" => {
            let picture = api.procedure_attachment(
                &parse(&msg["source"])?,
                parse(&msg["step"])?,
                parse(&msg["attachment"])?,
            )?;
            Ok(
                json!({"mime":picture.mime,"role":picture.role,"alt":picture.alt,
                       "data":STANDARD.encode(picture.bytes)}),
            )
        }
        "procedure_configuration" => {
            let doc = api.procedure_configuration(&parse(&msg["source"])?)?;
            Ok(
                json!({"revision":doc.revision,"title":doc.content.title,"station":doc.content.station,
                      "steps":doc.content.steps.len(),"translations":doc.content.translations.len()}),
            )
        }
        _ => Err(Error::InvalidInput),
    }
}

#[test]
#[ignore = "driven by pilot_tests.native_integration with a detached signed database"]
fn signed_client() {
    assert_eq!(std::env::var("PCMRP_TEST_STDIO").as_deref(), Ok("1"));
    let api = Integration {
        transport: Box::new(SignedFixture),
        context: parse(&receive()).unwrap(),
        installation: [7; 32],
    };
    let mut current = None;
    loop {
        let msg = receive();
        if msg["op"] == "quit" {
            break;
        }
        let result =
            run(&api, &mut current, msg).unwrap_or_else(|err| json!({"error":format!("{err:?}")}));
        emit(json!({"result":result}));
    }
}
