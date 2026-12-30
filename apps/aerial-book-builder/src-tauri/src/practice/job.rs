//! A document-enabled rehearsal owns a one-file launcher, the actual Python
//! worker and its descendants. The database has an independent test owner.
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use std::process::{Child, Command};
use windows::core::HSTRING;
use windows::Win32::Foundation::{GetLastError, ERROR_ALREADY_EXISTS, HANDLE};
use windows::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
    SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
    JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
};

const TOKEN: &str = "COMPANION_PRACTICE_JOB";

pub(super) struct DocumentJob(OwnedHandle);

impl DocumentJob {
    pub(super) fn prepare(command: &mut Command, enabled: bool) -> Result<Option<Self>, String> {
        if !enabled {
            // No token means a separately owned test launch. Mark this as
            // a desktop launch even if enrollment appears before Python starts.
            command.env(TOKEN, "without-documents");
            return Ok(None);
        }
        let token = uuid::Uuid::new_v4().simple().to_string();
        let name = HSTRING::from(format!(r"Local\CompanionPractice-{token}"));
        let mut options = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        options.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        // SAFETY: The name is alive until creation returns, the job is not
        // inheritable, and a successful handle transfers to its sole owner.
        let job = unsafe {
            let handle =
                CreateJobObjectW(None, &name).map_err(|_| "Cannot supervise practice documents")?;
            let last_error = GetLastError();
            let owned = OwnedHandle::from_raw_handle(handle.0);
            if last_error == ERROR_ALREADY_EXISTS {
                return Err("The practice document job was already in use".into());
            }
            SetInformationJobObject(
                handle,
                JobObjectExtendedLimitInformation,
                std::ptr::from_ref(&options).cast(),
                std::mem::size_of_val(&options) as u32,
            )
            .map_err(|_| "Cannot limit the practice document job")?;
            owned
        };
        // The inner worker checks membership before it admits the practice
        // company. Even a very fast bootstrap cannot run outside the job.
        command.env(TOKEN, token);
        Ok(Some(Self(job)))
    }

    pub(super) fn attach(&self, child: &Child) -> Result<(), String> {
        // SAFETY: Both owners outlive the call. No process IDs are looked up.
        unsafe {
            AssignProcessToJobObject(
                HANDLE(self.0.as_raw_handle()),
                HANDLE(child.as_raw_handle()),
            )
        }
        .map_err(|_| "Cannot own the practice worker".into())
    }
}
