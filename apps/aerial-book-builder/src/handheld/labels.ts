import { coreLabel } from '../localization/core';
import type { InterfaceLocale } from '../localization/locales';

// The optional reader and training sites have no desktop IPC or profile dependency.
// Keys are interface text only. Never look up titles, names, lesson text or answers.
export const spanish = {
  'Change interface language': 'Cambiar el idioma de la interfaz',
  'Manual for staff': 'Manual para el personal',
  'Checking your access and the approved copy…': 'Comprobando su acceso y la copia aprobada…',
  'The manual changed or is unavailable. Check your connection and staff access before trying again.':
    'El manual cambió o no está disponible. Verifique su conexión y su acceso de personal antes de volver a intentarlo.',
  'Manual hidden. Check access again to reopen it.':
    'Manual oculto. Compruebe el acceso de nuevo para volver a abrirlo.',
  'Check access again': 'Volver a comprobar el acceso',
  'Approved document': 'Documento aprobado',
  'Download approved original': 'Descargar original aprobado',
  'Word text preview. Check the original for pictures, tables and formatting before starting work.':
    'Vista previa del texto de Word. Compruebe las imágenes, tablas y el formato en el original antes de trabajar.',
  'This file cannot be previewed here. Open the approved original with your supervisor before working.':
    'Aquí no se puede mostrar este archivo. Abra el original aprobado con su supervisor antes de trabajar.',
  'Manual closed. Scan the staff code to open it again.':
    'Manual cerrado. Escanee el código del personal para volver a abrirlo.',
  'Fit width': 'Ajustar al ancho',
  'Enlarge page': 'Ampliar página',
  'Reading this file does not sign off a task or record training.':
    'Leer este archivo no confirma una tarea ni registra una capacitación.',
  'Add a photo of yourself or ask your trainer for another option.':
    'Agregue una foto de usted o pida otra opción a su instructor.',
  'Only include yourself. Skills supervisors can review this photo with your attempt. If you prefer not to share a photo, ask your trainer for another option.':
    'Incluya solo su imagen. Los supervisores de Competencias pueden revisar esta foto junto con su intento. Si prefiere no compartir una foto, pida otra opción a su instructor.',
  'Take or choose a photo of yourself': 'Tome o elija una foto de usted',
  'Scan the full visitor code to open an approved procedure on the secure site.':
    'Escanee el código de visitante completo para abrir el procedimiento aprobado en el sitio seguro.',
  'Find an instruction': 'Buscar una instrucción',
  'Try gauge or clip & gauge': 'Pruebe calibre o clip & calibre',
  Revision: 'Revisión',
  'Password required': 'Se requiere contraseña',
  'No posted instructions match this view.': 'No se encontraron instrucciones publicadas.',
  'Open a protected guide': 'Abrir una guía protegida',
  'Use the visitor password your supervisor gave you.':
    'Use la contraseña de visitante que le dio su supervisor.',
  'Check the visitor password and try again.':
    'Revise la contraseña de visitante e inténtelo de nuevo.',
  'Visitor password': 'Contraseña de visitante',
  'Open guide': 'Abrir guía',
  'Posted instructions': 'Instrucciones publicadas',
  'Guide language': 'Idioma de la guía',
  'Step by step': 'Paso a paso',
  'Live PDF': 'PDF vigente',
  'Opening PDF…': 'Abriendo PDF…',
  'The connection timed out. Try again.': 'Se agotó el tiempo de espera. Inténtelo de nuevo.',
  'This guide was hidden. Reopen to check its latest approval.':
    'Se ocultó la guía. Vuelva a abrirla para verificar la última aprobación.',
  'Offline. Reconnect before using this guide.':
    'Sin conexión. Vuelva a conectarse antes de usar esta guía.',
  'Work instructions': 'Instrucciones de trabajo',
  Close: 'Cerrar',
  'Guide closed. Scan the code to open it again.':
    'Guía cerrada. Escanee el código para volver a abrirla.',
  Folder: 'Carpeta',
  Refresh: 'Actualizar',
  'Checking the current guide…': 'Verificando la guía vigente…',
  'Try again': 'Volver a intentar',
  'For reference only. Record completed checks in Companion.':
    'Solo para consulta. Registre las verificaciones realizadas en Companion.',
  'This guide is unavailable. Ask the supervisor for a current visitor code.':
    'Esta guía no está disponible. Pida a su supervisor un código de visitante vigente.',
  'This guide changed. Open the latest approval before continuing.':
    'Esta guía cambió. Abra la última versión aprobada antes de continuar.',
  'Check your connection and try again. The guide cannot be verified while offline.':
    'Revise su conexión e inténtelo de nuevo. La guía no se puede verificar sin conexión.',
  'This guide is busy. Wait a minute and try again.':
    'La guía está ocupada. Espere un minuto y vuelva a intentarlo.',
  'The visitor password expired. Open the guide again.':
    'La contraseña de visitante venció. Vuelva a abrir la guía.',
  'The PDF could not be displayed. Open the step-by-step guide or ask the supervisor.':
    'No se pudo mostrar el PDF. Abra la guía paso a paso o consulte a su supervisor.',
  'Previous page': 'Página anterior',
  Page: 'Página',
  of: 'de',
  'Next page': 'Página siguiente',
  'Checking access…': 'Verificando el acceso…',
  'Download PDF': 'Descargar PDF',
  'Checking page…': 'Verificando la página…',
  'Guide page': 'Página de la guía',
  'For accessible text and video, choose Step by step.':
    'Para consultar el texto accesible y los videos, elija Paso a paso.',
  Correct: 'Correcto',
  Avoid: 'Evitar',
  'The photograph cannot be displayed. Stop and ask the supervisor.':
    'No se puede mostrar la foto. Deténgase y consulte a su supervisor.',
  Enlarge: 'Ampliar',
  'Large photograph': 'Foto ampliada',
  'Close photograph': 'Cerrar foto',
  'Checking media…': 'Verificando archivos…',
  'This clip cannot be played. Check with your supervisor.':
    'No se puede reproducir el video. Consulte a su supervisor.',
  Step: 'Paso',
  'Critical check': 'Verificación crítica',
  'Expected result': 'Resultado esperado',
  'Check in Companion': 'Verificar en Companion',
  to: 'a',
  'Pass or fail': 'Aprobado o no aprobado',
  'Record a reading': 'Registrar una lectura',
  'Confirm completion': 'Confirmar que se completó',
  'Attach a photo of the result.': 'Adjunte una foto del resultado.',
  'Previous step': 'Paso anterior',
  'Start over': 'Volver al inicio',
  'Next step': 'Paso siguiente',
  'Find a person': 'Buscar a una persona',
  'Name or initials': 'Nombre o iniciales',
  Skill: 'Competencia',
  'All skills': 'Todas las competencias',
  'Current training levels': 'Niveles actuales de capacitación',
  Team: 'Equipo',
  shown: 'en pantalla',
  ready: 'con el nivel requerido',
  Need: 'Se necesitan',
  Level: 'Nivel',
  'No team members match. Check the spelling or clear your search.':
    'No se encontraron integrantes del equipo. Revise el nombre o borre la búsqueda.',
  'Select a level to see what it means or record a new observation. Counts include the full team.':
    'Elija un nivel para ver su significado o registrar una observación. Los totales incluyen a todo el equipo.',
  'Close details': 'Cerrar detalles',
  Target: 'Objetivo',
  'Current level': 'Nivel actual',
  'Ask a supervisor to set a target in Skills.':
    'Pida a un supervisor que fije un objetivo en Competencias.',
  'Trainer sign-off': 'Firma del instructor',
  'Sign in on the staff site as a Skills supervisor. Both people must sign.':
    'Inicie sesión en el sitio del personal como supervisor de Competencias. Ambas personas deben firmar.',
  'Record observations in Companion with your supervisor.':
    'Registre las observaciones en Companion con su supervisor.',
  'Reconnect and refresh to check the current levels.':
    'Vuelva a conectarse y actualice la página para ver los niveles vigentes.',
  'This board was hidden. Refresh for the latest levels.':
    'Se ocultó el tablero. Actualícelo para ver los niveles vigentes.',
  'Offline. Reconnect and refresh the board.':
    'Sin conexión. Vuelva a conectarse y actualice el tablero.',
  Skills: 'Competencias',
  'Board closed. Scan the code to open it again.':
    'Tablero cerrado. Escanee el código para volver a abrirlo.',
  'Live skills matrix': 'Matriz de competencias en vivo',
  'Checking…': 'Verificando…',
  Checked: 'Verificado',
  'This board is no longer available. Ask a supervisor for the current code.':
    'Este tablero ya no está disponible. Pida a un supervisor el código vigente.',
  Ready: 'Listo',
  'No target': 'Sin objetivo',
  'To check': 'Por verificar',
  'In training': 'En capacitación',
  Renew: 'Renovar',
  Review: 'Revisar',
  'Check with your supervisor before continuing.': 'Consulte a su supervisor antes de continuar.',
  'Open the secure training page directly on your supervised device.':
    'Abra la página segura de capacitación directamente en su dispositivo supervisado.',
  'You are signed out. Scan your slip to continue.':
    'Se cerró la sesión. Escanee su comprobante para continuar.',
  'Course complete. Your progress is saved and you are signed out.':
    'Curso completado. Se guardó su avance y se cerró la sesión.',
  'This course link is unavailable. Use your own Windows account or ask your trainer for a new link.':
    'Este enlace del curso no está disponible. Use su propia cuenta de Windows o pida un enlace nuevo a su instructor.',
  'This station could not connect. Ask your trainer for help.':
    'La estación no pudo conectarse. Pida ayuda a su instructor.',
  'Signed out. Your saved progress will be here next time.':
    'Se cerró la sesión. Su avance estará disponible la próxima vez.',
  Training: 'Capacitación',
  'Finish and sign out': 'Terminar y cerrar sesión',
  'Sign out after': 'Cerrar sesión después de',
  'Signing out in': 'La sesión se cerrará en',
  'seconds.': 'segundos.',
  'second.': 'segundo.',
  'Keep learning': 'Seguir aprendiendo',
  'Your course link': 'Enlace a su curso',
  'Open your own course with the Windows account on this device. Check your name before you start.':
    'Abra su curso con la cuenta de Windows de este dispositivo. Verifique su nombre antes de empezar.',
  'Open my course': 'Abrir mi curso',
  'Leaving this tab signs you out. Keep your course link private.':
    'Al salir de esta pestaña se cerrará su sesión. No comparta el enlace a su curso.',
  'Use the original link to return to this course. Ask your trainer for a new one if it has expired.':
    'Use el enlace original para volver a este curso. Si venció, pida uno nuevo a su instructor.',
  'Enter a new station code to continue.': 'Ingrese un código de estación nuevo para continuar.',
  'Use a supervised device. Leaving this tab signs you out. The station stays set up until you close the page or end setup.':
    'Use un dispositivo supervisado. Al salir de esta pestaña se cerrará su sesión. La estación seguirá configurada hasta que cierre la página o finalice la configuración.',
  'Ask a supervisor for the station code. A personal training slip will not set up this device.':
    'Pida el código de estación a un supervisor. El comprobante personal de capacitación no sirve para configurar este dispositivo.',
  'Use the private code printed on your training slip. Ask your trainer for a new one if needed.':
    'Use el código privado de su comprobante de capacitación. Si necesita otro, pídaselo a su instructor.',
  'No code found. Try a clearer photo of the entire square or type the code.':
    'No se encontró el código. Use una foto más clara de todo el cuadro o escriba el código.',
  'Unable to read this image. Type the code instead.':
    'No se pudo leer la imagen. Escriba el código.',
  'Supervisor setup': 'Configuración del supervisor',
  'Training station': 'Estación de capacitación',
  'Set up this device': 'Configurar este dispositivo',
  'Start your lesson': 'Empezar la lección',
  'In Companion, go to Skills → Assignments → Shared training station. Scan the station code or enter it here.':
    'En Companion, vaya a Competencias → Asignaciones → Estación de capacitación compartida. Escanee el código de estación o escríbalo aquí.',
  'Scan your private training slip or enter the code under the square.':
    'Escanee su comprobante privado de capacitación o escriba el código que aparece debajo del cuadro.',
  'Live scanner': 'Escáner en vivo',
  'Stop camera': 'Detener cámara',
  'Scan with camera': 'Escanear con la cámara',
  'Reading photo…': 'Leyendo foto…',
  'Choose a photo of the code': 'Elegir foto del código',
  or: 'o',
  'Station code': 'Código de estación',
  'Your training code': 'Su código de capacitación',
  'You can leave out the dashes.': 'Puede omitir los guiones.',
  'Use this station': 'Usar esta estación',
  'Open my lesson': 'Abrir mi lección',
  'End station setup': 'Finalizar la configuración de la estación',
  'Your trainer changed this lesson. Scan your slip again to see the latest version.':
    'Su instructor cambió la lección. Escanee de nuevo el comprobante para ver la versión vigente.',
  'The station lost its connection. Scan your slip again.':
    'La estación perdió la conexión. Escanee de nuevo su comprobante.',
  'Your answer was saved. Scan again to see the latest results.':
    'Se guardó su respuesta. Vuelva a escanear para ver los resultados más recientes.',
  'You got': 'Acertó',
  'correct.': 'preguntas.',
  'Completed.': 'Completado.',
  'Sent to your trainer.': 'Enviado a su instructor.',
  'Ask your trainer to review this activity.': 'Pida a su instructor que revise esta actividad.',
  'Read the instructions and try again.': 'Lea las instrucciones y vuelva a intentarlo.',
  'Your answer was saved. Scan your slip again to see the result.':
    'Se guardó su respuesta. Escanee su comprobante de nuevo para ver el resultado.',
  'Your course': 'Su curso',
  complete: 'completadas',
  Due: 'Vence el',
  'Course activities': 'Actividades del curso',
  Completed: 'Completada',
  'With trainer': 'Con el instructor',
  'Ask your trainer': 'Consulte a su instructor',
  // The station shows this as a complete heading after submission.
  'All available activities are in': 'Se enviaron todas las actividades disponibles',
  'Your trainer can help with any remaining items. Sign out before handing over this device.':
    'Su instructor puede ayudarle con lo que quede pendiente. Cierre la sesión antes de entregar este dispositivo.',
  'Signed out. The station is ready for another person.':
    'Se cerró la sesión. La estación está lista para otra persona.',
  'The media in this lesson changed. Ask your trainer to check it.':
    'Los archivos de la lección cambiaron. Pida a su instructor que los revise.',
  'The illustration could not be shown.': 'No se pudo mostrar la ilustración.',
  Loading: 'Cargando',
  'This instruction could not be verified. Ask your trainer to check it.':
    'No se pudo verificar esta instrucción. Pida a su instructor que la revise.',
  'The instruction could not be opened. Check the connection.':
    'No se pudo abrir la instrucción. Revise la conexión.',
  'Opening the approved instruction…': 'Abriendo la instrucción aprobada…',
  'Approved instruction · Rev': 'Instrucción aprobada · Rev.',
  'Read in': 'Leer en',
  'Also review': 'Revise también',
  revision: 'revisión',
  'with your trainer.': 'con su instructor.',
  'A linked instruction changed. Check the assigned revision with your trainer.':
    'Cambió una instrucción vinculada. Confirme la revisión asignada con su instructor.',
  'A linked instruction changed. Ask your supervisor to review this procedure before continuing.':
    'Cambió una instrucción vinculada. Pida a su supervisor que revise este procedimiento antes de continuar.',
  'I read the instructions and checked the examples.':
    'Leí las instrucciones y revisé los ejemplos.',
  'Choose a clear PNG or JPEG photo up to 10 MB.':
    'Elija una foto clara en PNG o JPEG de hasta 10 MB.',
  'Change photo': 'Cambiar foto',
  'Take or choose a photo of your work': 'Tomar o elegir una foto de su trabajo',
  'Your evidence': 'Su evidencia',
  'Remove photo': 'Quitar foto',
  'Check this activity and try again.': 'Revise esta actividad e inténtelo de nuevo.',
  'Check the saved answer before continuing.':
    'Verifique la respuesta guardada antes de continuar.',
  'Trainer note': 'Nota del instructor',
  'A trainer will review your work before you receive credit.':
    'Un instructor revisará su trabajo antes de acreditarle la actividad.',
  'Complete this activity': 'Completar esta actividad',
  'I reviewed this lesson again.': 'Volví a revisar esta lección.',
  'Unlimited tries': 'Intentos ilimitados',
  'Knowledge check': 'Evaluación de conocimientos',
  'try left': 'intento disponible',
  'tries left': 'intentos disponibles',
  'Choose one answer per question. Get all of them right to pass.':
    'Elija una respuesta por pregunta. Para aprobar debe acertar todas.',
  'Note for your trainer (optional)': 'Nota para su instructor (opcional)',
  'Sign with your name': 'Firme con su nombre',
  'I am': 'Soy',
  'and I completed this activity.': 'y completé esta actividad.',
  'Check my answer': 'Verificar mi respuesta',
  'Send to my trainer': 'Enviar a mi instructor',
  'Check answers': 'Revisar respuestas',
  'Complete activity': 'Completar actividad',
  'Observation recorded.': 'Observación registrada.',
  'This sign-off is closed. Scan the live matrix to begin another observation.':
    'La firma se cerró. Escanee la matriz en vivo para iniciar otra observación.',
  'Check the current training record before starting again. The service may already have saved it.':
    'Revise el registro de capacitación antes de empezar de nuevo. Es posible que ya se haya guardado.',
  'This observation is unavailable. Sign in as an authorized trainer and reopen the current matrix.':
    'Esta observación no está disponible. Inicie sesión como instructor autorizado y vuelva a abrir la matriz vigente.',
  'The reply was interrupted. Check this observation using the same reference.':
    'Se interrumpió la respuesta. Verifique esta observación con la misma referencia.',
  'Check the level, the observation and both signatures.':
    'Revise el nivel, la observación y ambas firmas.',
  'Level demonstrated': 'Nivel demostrado',
  'Choose a level': 'Elegir nivel',
  '0 · Not yet demonstrated': '0 · Aún sin demostrar',
  'What did you observe?': '¿Qué observó?',
  'Describe the task and result.': 'Describa la tarea y el resultado.',
  'Operator signature': 'Firma del operador',
  'Trainer signature': 'Firma del instructor',
  'Each person types their own name as shown above.':
    'Cada persona debe escribir su propio nombre tal como aparece arriba.',
  'Enter the operator name as shown on the record.':
    'Escriba el nombre del operador tal como aparece en el registro.',
  'Use the trainer name on the signed-in account.':
    'Use el nombre del instructor que figura en la cuenta de la sesión actual.',
  'We both reviewed this observation.': 'Ambos revisamos esta observación.',
  'Check saved result': 'Verificar resultado guardado',
  'Record observation': 'Registrar observación',
  'The live matrix will refresh automatically. You can close this page.':
    'La matriz en vivo se actualizará automáticamente. Puede cerrar esta página.',
  'Checking the current target and your sign-in…': 'Verificando el objetivo actual y su sesión…',
  'This pass is unavailable. Ask the trainer to check the station and slip.':
    'Este pase no está disponible. Pida al instructor que revise la estación y el comprobante.',
  'The training service could not be reached. Check the connection and try again.':
    'No se pudo contactar al servicio de capacitación. Revise la conexión y vuelva a intentarlo.',
  'Your answer might already be saved. Use Check my answer to verify it without a second attempt.':
    'Es posible que su respuesta ya se haya guardado. Elija Verificar mi respuesta para comprobarlo sin gastar otro intento.',
  'Use a smaller photo. The answer must fit within 256 KB.':
    'Use una foto más pequeña. La respuesta debe ocupar como máximo 256 KB.',
  'This course link is unavailable. Check your account or contact your trainer.':
    'El enlace del curso no está disponible. Revise su cuenta o consulte a su instructor.',
  'Check both names and sign separately.': 'Revise ambos nombres y firmen por separado.',
  'Choose another trainer to record this observation.':
    'Elija otro instructor para registrar esta observación.',
  'The target or its access changed. Open the live matrix again.':
    'Cambió el objetivo o el acceso. Vuelva a abrir la matriz en vivo.',
  'Check every answer and the required evidence.':
    'Revise todas las respuestas y la evidencia requerida.',
  'This course link changed. Open your latest link or contact your trainer.':
    'El enlace del curso cambió. Abra el enlace más reciente o consulte a su instructor.',
  'This lesson changed or is no longer available. Scan your slip again or ask your trainer.':
    'La lección cambió o ya no está disponible. Escanee de nuevo su comprobante o consulte a su instructor.',
  'Check the answers, name and photo before you try again.':
    'Revise las respuestas, el nombre y la foto antes de volver a intentarlo.',
  'The station account changed. Start again with your trainer.':
    'La cuenta de la estación cambió. Vuelva a empezar con su instructor.',
  'This activity is no longer open. Ask your trainer for help.':
    'Esta actividad ya está cerrada. Pida ayuda a su instructor.',
  'Read the linked instruction first.': 'Lea primero la instrucción vinculada.',
  'Choose one answer for every question.': 'Elija una respuesta para cada pregunta.',
  'Sign with your own name.': 'Firme con su propio nombre.',
  'Add a photo of your work.': 'Agregue una foto de su trabajo.',
  'Confirm you completed the activity before sending.':
    'Confirme que completó la actividad antes de enviarla.',
  'Camera unavailable. Choose a photo or type the code instead.':
    'La cámara no está disponible. Elija una foto o escriba el código.',
  'No code found in 30 seconds. Try again closer to the label or choose a photo.':
    'No se encontró un código en 30 segundos. Acérquese a la etiqueta y vuelva a intentarlo o elija una foto.',
  'Camera stopped. Start it again or choose a photo.':
    'La cámara se detuvo. Vuelva a iniciarla o elija una foto.',
  'Camera access was denied. Choose a photo or type the code.':
    'Se denegó el acceso a la cámara. Elija una foto o escriba el código.',
  'This device cannot read photos. Type the printed code instead.':
    'Este dispositivo no puede leer fotos. Escriba el código impreso.',
  'Choose a PNG or JPEG up to 10 MB.': 'Elija un archivo PNG o JPEG de hasta 10 MB.',
  'Type your full name': 'Escriba su nombre completo',
  'Add a handwritten signature (optional)': 'Agregar firma manuscrita (opcional)',
  'Use a pen, mouse or finger in the box. Your typed signature also works on its own.':
    'Use un lápiz, el ratón o un dedo en el recuadro. También puede usar solo la firma escrita con el teclado.',
  'Draw your signature': 'Dibuje su firma',
  'Clear drawing': 'Borrar dibujo',
  'The drawing is full. Clear it to start again.':
    'El dibujo alcanzó el límite. Bórrelo para volver a empezar.',
  'Your name, training assignment, station account and time go to your trainer.':
    'El instructor recibe su nombre, asignación de capacitación, cuenta de estación y hora.',
  'Your sign-in and the time are saved with this signature.':
    'Su cuenta y la hora se guardan junto con esta firma.',
} as const;

export type HandheldLanguage = InterfaceLocale;
export type HandheldKey = keyof typeof spanish;
export function handheldText(language: HandheldLanguage) {
  const t = (key: HandheldKey) => (language === 'es' ? spanish[key] : coreLabel(language, key));
  // Local checks report English keys asynchronously. Resolve them at render time
  // so switching controls also updates pending or recovered notices.
  const notice = (key: string) =>
    t(
      Object.hasOwn(spanish, key)
        ? (key as HandheldKey)
        : 'Check with your supervisor before continuing.',
    );
  return { t, notice, language };
}
