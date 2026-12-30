import { useUiLanguage } from '../service/interfaceLanguage';
import { pairLabel } from '../localization/core';

const words = {
  checkEdit: [
    'Review the steps, captions and translations. Saving creates a new draft and keeps the approval rules.',
    'Revise los pasos, las descripciones y las traducciones. Se creará un borrador nuevo con las mismas reglas de aprobación.',
  ],
  openEdit: ['Open saved revision', 'Abrir revisión guardada'],
  matchEdit: [
    'Match this code with the desktop before opening the procedure.',
    'Compruebe que el código coincida con el del equipo antes de abrir el procedimiento.',
  ],
  staleEdit: [
    'The saved revision changed. Check the latest version on the desktop before editing again.',
    'Cambió la revisión guardada. Compruebe la última versión en el equipo antes de volver a editar.',
  ],
  pinnedStep: [
    'Keep linked steps in their original positions.',
    'Mantenga los pasos vinculados en sus posiciones originales.',
  ],
  app: ['New procedure', 'Nuevo procedimiento'],
  private: ['Private draft', 'Borrador privado'],
  secure: [
    'Use your Windows work account on this staff site. Only procedure supervisors can create drafts. Approval takes place separately.',
    'Use su cuenta de Windows del trabajo en este sitio interno. Solo los supervisores pueden crear borradores. La aprobación se realiza por separado.',
  ],
  start: ['Check access and begin', 'Verificar acceso y empezar'],
  checking: ['Checking your access…', 'Verificando el acceso…'],
  access: [
    'This Windows account cannot continue. Check your staff access and sign in again.',
    'Esta cuenta de Windows no puede continuar. Revise sus permisos e inicie sesión de nuevo.',
  ],
  invalid: [
    'Check the reference, steps and review details before continuing.',
    'Revise la referencia, los pasos y la información de aprobación antes de continuar.',
  ],
  changed: [
    'The site or review rules changed. Check your entries and review again.',
    'El sitio o las reglas de aprobación cambiaron. Compruebe los datos y revise de nuevo.',
  ],
  conflict: [
    'Choose a new reference. To edit an existing procedure, open it on the desktop and choose Edit on phone.',
    'Elija otra referencia. Para editar un procedimiento existente, ábralo en el equipo y elija Editar en el teléfono.',
  ],
  review: [
    'Check the required signatures. Choose eligible reviewers or an available group.',
    'Compruebe las firmas requeridas. Elija revisores autorizados o un grupo disponible.',
  ],
  media: [
    'Check each file and try again. If a file changed, remove it and prepare a new copy.',
    'Revise cada archivo y vuelva a intentarlo. Si cambió, quítelo y prepare una copia nueva.',
  ],
  large: [
    'This draft exceeds the transfer limit. Shorten it or divide the work into smaller procedures.',
    'El borrador supera el límite de transferencia. Acórtelo o divida el trabajo en procedimientos más pequeños.',
  ],
  retry: [
    'Check your staff connection and try again. Stay on this page to keep your work.',
    'Verifique la conexión interna y vuelva a intentarlo. Mantenga la página abierta para conservar el trabajo.',
  ],
  expired: [
    'This private page was cleared after 15 minutes of inactivity.',
    'Se borró esta página privada tras 15 minutos de inactividad.',
  ],
  idle: [
    'Keep this page open. Unsent work clears after 15 minutes of inactivity or when you leave.',
    'Mantenga esta página abierta. El contenido sin enviar se borra tras 15 minutos de inactividad o al salir.',
  ],
  cleared: ['This private page has been cleared.', 'Se borró el contenido de esta página privada.'],
  standby: [
    'The draft is hidden. Check your account to continue.',
    'El borrador está oculto. Verifique su cuenta para continuar.',
  ],
  again: ['Try again', 'Reintentar'],
  close: ['Close and clear', 'Cerrar y borrar'],
  cancel: ['Cancel', 'Cancelar'],
  discard: ['Discard this draft?', '¿Descartar este borrador?'],
  confirm: ['Discard work', 'Descartar trabajo'],
  keep: ['Keep editing', 'Seguir editando'],
  details: ['Procedure details', 'Datos del procedimiento'],
  reference: ['New reference', 'Referencia nueva'],
  referenceHint: [
    'Use 1–31 letters, numbers, periods, underscores or hyphens. Start with a letter or number.',
    'Use de 1 a 31 letras, números, puntos, guiones bajos o guiones. Empiece con una letra o un número.',
  ],
  title: ['Procedure title', 'Título del procedimiento'],
  station: ['Workstation', 'Estación de trabajo'],
  site: ['Site', 'Sitio'],
  select: ['Select…', 'Seleccionar…'],
  language: ['Instruction language', 'Idioma de las instrucciones'],
  folder: ['Folder', 'Carpeta'],
  subfolder: ['Subfolder', 'Subcarpeta'],
  tags: ['Tags, separated by commas', 'Etiquetas separadas por comas'],
  restricted: ['Restricted tags', 'Etiquetas restringidas'],
  reason: ['Reason for this revision', 'Motivo de esta revisión'],
  first: ['First issue', 'Primera edición'],
  signoffs: ['Supervisor signatures', 'Firmas de supervisión'],
  standard: ['Add first step', 'Agregar primer paso'],
  video: ['Steps from video', 'Pasos a partir de un video'],
  edit: ['Edit', 'Editar'],
  step: ['Step', 'Paso'],
  steps: ['Steps', 'Pasos'],
  stepTitle: ['Step title', 'Título del paso'],
  instruction: ['Instruction', 'Instrucción'],
  expected: ['Expected result', 'Resultado esperado'],
  warning: ['Warning', 'Advertencia'],
  pass: ['Require a pass or fail check', 'Exigir verificación de aprobado o fallido'],
  critical: ['Critical step', 'Paso crítico'],
  add: ['Add step', 'Agregar paso'],
  insert: ['Insert after this step', 'Insertar después de este paso'],
  moveUp: ['Move earlier', 'Mover antes'],
  moveDown: ['Move later', 'Mover después'],
  remove: ['Remove step', 'Quitar paso'],
  removeConfirm: ['Remove the step and its files?', '¿Quitar el paso y sus archivos?'],
  tools: ['Organize steps', 'Organizar pasos'],
  attachments: ['Photos and clips', 'Fotos y clips'],
  caption: ['Caption', 'Descripción'],
  fileRole: ['Show as', 'Mostrar como'],
  show: ['Example', 'Ejemplo'],
  good: ['OK', 'Correcto'],
  bad: ['Not OK', 'Incorrecto'],
  thumbnail: ['Use as procedure thumbnail', 'Usar como miniatura del procedimiento'],
  removeFile: ['Remove file', 'Quitar archivo'],
  mark: [
    'Edit a copy to mark a photo, hide sensitive areas or trim a clip. Use Steps from video to import a recording.',
    'Edite una copia para marcar fotos, ocultar zonas privadas o recortar un video. Use Pasos a partir de un video para importar una grabación.',
  ],
  preview: ['Review draft', 'Revisar borrador'],
  verify: ['Checking the reference and reviewers…', 'Verificando la referencia y los revisores…'],
  route: ['Approval rules', 'Reglas de aprobación'],
  required: ['Required reviewers', 'Revisores requeridos'],
  reviewer: ['Reviewer', 'Revisor'],
  pool: ['Use the eligible group', 'Usar el grupo autorizado'],
  unassigned: ['Leave unassigned', 'Sin asignar'],
  unavailable: ['Unavailable', 'No disponible'],
  independent: [
    'A different employee must approve this procedure.',
    'Otro empleado debe aprobar este procedimiento.',
  ],
  check: [
    'Check every step, result, warning and image. Saving sends the reviewed copies for approval and requires training reassessment.',
    'Revise los pasos, los resultados, las advertencias y las imágenes. Al guardar se envían las copias revisadas para aprobación y se exige reevaluar la capacitación.',
  ],
  consent: [
    'I checked these instructions and removed private details.',
    'Revisé estas instrucciones y eliminé los datos privados.',
  ],
  save: ['Save draft for review', 'Guardar borrador para revisión'],
  sending: ['Sending media', 'Enviando archivos'],
  saving: ['Saving the draft…', 'Guardando el borrador…'],
  stop: ['Stop transfer', 'Detener envío'],
  paused: [
    'Transfer stopped. No draft was sent. Unused pieces expire within the staging window.',
    'Envío detenido. No se envió ningún borrador. Las partes sin usar caducan al finalizar el plazo de preparación.',
  ],
  unknown: [
    'The save is unconfirmed. Check this exact submission before creating another draft. If you leave, check the reference at a workstation first.',
    'No se confirmó el guardado. Compruebe este mismo envío antes de crear otro borrador. Si sale, verifique primero la referencia en una estación de trabajo.',
  ],
  verifySave: ['Check this submission', 'Comprobar este envío'],
  success: ['Draft saved', 'Borrador guardado'],
  release: [
    'Review and approve separately in Procedures at a workstation. This draft is not published.',
    'Revise y apruebe por separado en Procedimientos en una estación de trabajo. Este borrador no se ha publicado.',
  ],
  new: ['Start another procedure', 'Iniciar otro procedimiento'],
  choose: ['Choose MP4 or WebM', 'Elegir MP4 o WebM'],
  recording: ['Record a demonstration', 'Grabar una demostración'],
  description: [
    'Record up to 59 seconds or choose a local recording. Only reviewed images and silent clips can be included.',
    'Grabe hasta 59 segundos o elija una grabación local. Solo puede incluir imágenes y videos sin sonido tras revisarlos.',
  ],
  audio: ['Use local speech for suggested steps', 'Usar voz local para sugerir pasos'],
  captions: [
    'This device cannot transcribe this file. You can use captions, review scene changes or select frames.',
    'Este dispositivo no puede transcribir el archivo. Puede usar subtítulos, revisar cambios de escena o elegir fotogramas.',
  ],
  explain: [
    'Allow the microphone, wait for the listening notice and pause between actions. No voice recording is attached.',
    'Permita el micrófono, espere el aviso de escucha y haga pausas entre acciones. No se adjunta ninguna grabación de voz.',
  ],
  mic: ['Checking on-device speech…', 'Comprobando voz en el dispositivo…'],
  listening: [
    'Listening locally. Describe each action now.',
    'Escucha local activa. Describa cada acción ahora.',
  ],
  manual: [
    'On-device narration is unavailable. Choose frames or review scene changes, then write the instructions.',
    'La narración local no está disponible. Elija fotogramas o revise los cambios de escena y escriba las instrucciones.',
  ],
  cue: ['Sound the countdown', 'Activar el sonido de la cuenta atrás'],
  noCamera: [
    'Camera recording is unavailable here. Choose a local recording or add steps by hand.',
    'La grabación con cámara no está disponible aquí. Elija una grabación local o agregue pasos a mano.',
  ],
  prepare: [
    'Preparing the recording on this device…',
    'Preparando la grabación en este dispositivo…',
  ],
  timing: [
    'Choose Draft from narration. Phrase times are estimates. Check each action, trim its clip and correct any wording before adding the steps.',
    'Elija «Redactar a partir de la narración». Los tiempos son aproximados. Compruebe cada acción, recorte el video y corrija el texto antes de agregar los pasos.',
  ],
  restart: ['Choose another recording', 'Elegir otra grabación'],
  recordError: [
    'The recording could not be prepared. Check camera access or choose a playable MP4 or WebM.',
    'No se pudo preparar la grabación. Verifique el acceso a la cámara o elija un archivo MP4 o WebM reproducible.',
  ],
  launch: ['Create on a staff phone', 'Crear en un teléfono de trabajo'],
  scan: [
    'Scan with your camera and use your own Windows account. This starts a separate procedure. It cannot open this draft or approve a procedure.',
    'Escanee con la cámara y use su propia cuenta de Windows. Se inicia otro procedimiento. No puede abrir este borrador ni aprobar procedimientos.',
  ],
} as const;

export type Key = keyof typeof words;
export function useWords() {
  const language = useUiLanguage();
  return (key: Key) => pairLabel(language, words[key]);
}
