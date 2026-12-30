//! Classic Outlook's local editor. Member names are constants. There are no
//! shell arguments, URLs, files, automatic address-book lookups or send calls.
use super::Draft;
use windows::{
    core::{w, Result as WinResult, GUID, PCWSTR},
    Win32::System::{
        Com::{
            CoCreateInstance, CoInitializeEx, CoUninitialize, IDispatch, CLSCTX_LOCAL_SERVER,
            COINIT_APARTMENTTHREADED, DISPATCH_FLAGS, DISPATCH_METHOD, DISPATCH_PROPERTYGET,
            DISPATCH_PROPERTYPUT, DISPPARAMS,
        },
        Variant::VARIANT,
    },
};

const OUTLOOK: GUID = GUID::from_u128(0x0006f03a_0000_0000_c000_000000000046);
const FAILED: &str = "reorder-draft-unavailable";
const OL_MAIL_ITEM: i32 = 0;
const OL_FORMAT_PLAIN: i32 = 1;
const PROPERTY_VALUE: i32 = -3; // Automation DISPID_PROPERTYPUT

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(i32)]
enum Field {
    To = 1,
    Cc = 2,
    Bcc = 3,
}

trait Editor {
    fn recipient(&self, field: Field, address: &str) -> Result<(), &'static str>;
    fn text(&self, subject: &str, body: &str) -> Result<(), &'static str>;
    fn show(&self, count: usize) -> Result<(), &'static str>;
}

fn compose(editor: &impl Editor, draft: &Draft) -> Result<(), &'static str> {
    editor.recipient(Field::To, &draft.to)?;
    for (field, addresses) in [
        (Field::To, &draft.to_more),
        (Field::Cc, &draft.cc),
        (Field::Bcc, &draft.bcc),
    ] {
        for address in addresses {
            editor.recipient(field, address)?;
        }
    }
    editor.text(&draft.subject, &draft.message.replace('\n', "\r\n"))?;
    editor.show(1 + draft.to_more.len() + draft.cc.len() + draft.bcc.len())
}

struct Apartment;
impl Drop for Apartment {
    fn drop(&mut self) {
        // SAFETY: created only after successful initialization on this worker.
        unsafe { CoUninitialize() };
    }
}

pub(super) fn display(draft: &Draft) -> Result<(), &'static str> {
    // SAFETY: all automation objects stay on this thread and are released
    // before the apartment guard. An incompatible apartment fails closed.
    unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) }
        .ok()
        .map_err(|_| FAILED)?;
    let _apartment = Apartment;
    // SAFETY: fixed Outlook Application CLSID, no aggregation and local server only.
    let app: IDispatch =
        unsafe { CoCreateInstance(&OUTLOOK, None, CLSCTX_LOCAL_SERVER) }.map_err(|_| FAILED)?;
    let mail = object(&app, w!("CreateItem"), Some(OL_MAIL_ITEM.into()))?;
    let recipients = object(&mail, w!("Recipients"), None)?;
    let inspector = Inspector { mail, recipients };
    if integer(&inspector.recipients, w!("Count"))? != 0 {
        return Err(FAILED);
    }
    compose(&inspector, draft)
}

struct Inspector {
    mail: IDispatch,
    recipients: IDispatch,
}
impl Editor for Inspector {
    fn recipient(&self, field: Field, address: &str) -> Result<(), &'static str> {
        let person = object(&self.recipients, w!("Add"), Some(address.into()))?;
        put(&person, w!("Type"), (field as i32).into())?;
        if integer(&person, w!("Type"))? != field as i32 {
            return Err(FAILED);
        }
        Ok(())
    }
    fn text(&self, subject: &str, body: &str) -> Result<(), &'static str> {
        put(&self.mail, w!("BodyFormat"), OL_FORMAT_PLAIN.into())?;
        put(&self.mail, w!("Subject"), subject.into())?;
        put(&self.mail, w!("Body"), body.into())
    }
    fn show(&self, count: usize) -> Result<(), &'static str> {
        if usize::try_from(integer(&self.recipients, w!("Count"))?).ok() != Some(count) {
            return Err(FAILED);
        }
        invoke(&self.mail, w!("Display"), DISPATCH_METHOD, None)
            .map(|_| ())
            .map_err(|_| FAILED)
    }
}

fn integer(target: &IDispatch, name: PCWSTR) -> Result<i32, &'static str> {
    let result = invoke(target, name, DISPATCH_PROPERTYGET, None).map_err(|_| FAILED)?;
    i32::try_from(&result).map_err(|_| FAILED)
}

fn object(
    target: &IDispatch,
    name: PCWSTR,
    arg: Option<VARIANT>,
) -> Result<IDispatch, &'static str> {
    let flags = if arg.is_some() {
        DISPATCH_METHOD
    } else {
        DISPATCH_PROPERTYGET
    };
    let result = invoke(target, name, flags, arg).map_err(|_| FAILED)?;
    IDispatch::try_from(&result).map_err(|_| FAILED)
}

fn put(target: &IDispatch, name: PCWSTR, value: VARIANT) -> Result<(), &'static str> {
    invoke(target, name, DISPATCH_PROPERTYPUT, Some(value))
        .map(|_| ())
        .map_err(|_| FAILED)
}

fn invoke(
    target: &IDispatch,
    name: PCWSTR,
    flags: DISPATCH_FLAGS,
    mut arg: Option<VARIANT>,
) -> WinResult<VARIANT> {
    let mut id = 0;
    let mut property = PROPERTY_VALUE;
    let mut params = DISPPARAMS::default();
    if let Some(value) = arg.as_mut() {
        params.rgvarg = value;
        params.cArgs = 1;
    }
    if flags == DISPATCH_PROPERTYPUT {
        params.rgdispidNamedArgs = &mut property;
        params.cNamedArgs = 1;
    }
    let mut result = VARIANT::default();
    // SAFETY: names come from static wide literals. Each pointer references a
    // single local of the declared type for the duration of this synchronous call.
    unsafe {
        target.GetIDsOfNames(&GUID::zeroed(), &name, 1, 0x0409, &mut id)?;
        target.Invoke(
            id,
            &GUID::zeroed(),
            0x0409,
            flags,
            &params,
            Some(&mut result),
            None,
            None,
        )?;
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::{Cell, RefCell};

    #[derive(Default)]
    struct Recorder {
        recipients: RefCell<Vec<(Field, String)>>,
        text: RefCell<String>,
        shown: Cell<usize>,
        fail_private: bool,
    }
    impl Editor for Recorder {
        fn recipient(&self, field: Field, address: &str) -> Result<(), &'static str> {
            if self.fail_private && field == Field::Bcc {
                return Err(FAILED);
            }
            self.recipients
                .borrow_mut()
                .push((field, address.to_owned()));
            Ok(())
        }
        fn text(&self, subject: &str, body: &str) -> Result<(), &'static str> {
            self.text.replace(format!("{subject}\n{body}"));
            Ok(())
        }
        fn show(&self, count: usize) -> Result<(), &'static str> {
            self.shown.set(count);
            Ok(())
        }
    }

    #[test]
    fn private_addresses_stay_typed_and_a_failed_bcc_never_opens_an_incomplete_draft() {
        let draft = Draft {
            to: "buy@demo.invalid".into(),
            to_more: vec!["extra@demo.invalid".into()],
            cc: vec!["copy@demo.invalid".into()],
            bcc: vec!["hidden@demo.invalid".into()],
            subject: "A & B".into(),
            message: "50% + <literal>\nSecond".into(),
        };
        let fake = Recorder::default();
        compose(&fake, &draft).unwrap();
        assert_eq!(fake.shown.get(), 4);
        assert_eq!(
            fake.recipients.borrow()[1],
            (Field::To, draft.to_more[0].clone())
        );
        assert_eq!(
            fake.recipients.borrow()[3],
            (Field::Bcc, draft.bcc[0].clone())
        );
        assert_eq!(*fake.text.borrow(), "A & B\n50% + <literal>\r\nSecond");
        let broken = Recorder {
            fail_private: true,
            ..Recorder::default()
        };
        assert!(compose(&broken, &draft).is_err());
        assert_eq!(broken.shown.get(), 0);
    }
}
