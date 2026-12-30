import { createContext, useContext } from 'react';
import { pairLabel } from '../localization/core';
import type { InterfaceLocale } from '../localization/locales';

// Independent of the desktop vocabulary and transport.
const labels = {
  capture: ['Procedure capture', 'Captura de procedimiento'],
  language: ['Language', 'Idioma'],
  link: ['Check the code', 'Verifique el código'],
  pending: ['Checking your work account…', 'Verificando su cuenta de trabajo…'],
  pair: [
    'Scan a new code from Procedures. Use the same work account on both devices.',
    'Escanee un código nuevo en Procedimientos. Use la misma cuenta de trabajo en ambos equipos.',
  ],
  retry: [
    'Check your connection. Your work stays on this phone while this page is open.',
    'Revise la conexión. Su trabajo permanece en el teléfono mientras esta página esté abierta.',
  ],
  check: ['Check again', 'Volver a verificar'],
  expired: [
    'Time is up. Get a new code from the desktop editor.',
    'Se acabó el tiempo. Obtenga un código nuevo en el editor de escritorio.',
  ],
  partial: [
    'This transfer started on another page. Return there to finish, or replace the code on the desktop.',
    'El envío comenzó en otra página. Vuelva allí para terminarlo o cambie el código en el escritorio.',
  ],
  closed: [
    'This page is clear. Close the code in the desktop editor to discard any staged files.',
    'La página quedó vacía. Cierre el código en el editor de escritorio para descartar los archivos pendientes.',
  ],
  sent: ['Ready on the desktop', 'Listo en el escritorio'],
  finish: [
    'Choose Check phone in Procedures. Review and add the material before time runs out. Only the desktop can save a draft for approval.',
    'Elija Revisar teléfono en Procedimientos. Revise y agregue el material antes de que se acabe el tiempo. Solo el escritorio puede guardar un borrador para aprobación.',
  ],
  ending: ['Close this page', 'Cerrar esta página'],
  clear: ['Clear this phone', 'Borrar de este teléfono'],
  confirm: [
    'Clear these notes and photos from this phone?',
    '¿Desea borrar las notas y fotos de este teléfono?',
  ],
  leave: ['Keep editing', 'Seguir editando'],
  code: ['Code', 'Código'],
  match: [
    'Match this code to the one on your desktop.',
    'Compare el código con el que aparece en su escritorio.',
  ],
  time: ['Time left', 'Tiempo restante'],
  step: ['Step', 'Paso'],
  new: ['New step', 'Paso nuevo'],
  titleLabel: ['Step title', 'Título del paso'],
  wordsLabel: ['Instruction', 'Instrucción'],
  hint: ['What should the operator do?', '¿Qué debe hacer el operador?'],
  add: ['Add another step', 'Agregar otro paso'],
  remove: ['Remove', 'Quitar'],
  removeStep: ['Remove this step', 'Quitar este paso'],
  removeAsk: ['Remove this step and all its material?', '¿Quitar este paso y todo su material?'],
  prev: ['Earlier', 'Antes'],
  next: ['Later', 'Después'],
  camera: ['Take photo', 'Tomar foto'],
  video: ['Record video', 'Grabar video'],
  files: ['Choose files', 'Elegir archivos'],
  photos: ['Choose photos', 'Elegir fotos'],
  photoOnly: [
    'Use JPEG or PNG photos here. Open videos with the video editor.',
    'Use fotos JPEG o PNG aquí. Abra los videos en el editor de video.',
  ],
  constraints: [
    'Up to 6 files per step. JPEG, PNG or finished MP4 and WebM clips under 60 seconds, 8 MiB each.',
    'Hasta 6 archivos por paso. JPEG, PNG o clips MP4 y WebM finalizados de menos de 60 segundos, 8 MiB cada uno.',
  ],
  clip: ['Video', 'Video'],
  photo: ['Photo', 'Foto'],
  role: ['Show as', 'Mostrar como'],
  show: ['Example', 'Ejemplo'],
  good: ['Correct', 'Correcto'],
  bad: ['Incorrect', 'Incorrecto'],
  description: ['Caption', 'Descripción'],
  descriptionHint: ['What should they notice?', '¿En qué deben fijarse?'],
  instructionLanguage: ['Instruction language', 'Idioma de la instrucción'],
  dictate: ['Dictate', 'Dictar'],
  local: [
    'On-device dictation. Check the words before sending.',
    'Dictado en el dispositivo. Revise el texto antes de enviarlo.',
  ],
  type: [
    'Type your instruction. This phone does not offer on-device dictation.',
    'Escriba la instrucción. Este teléfono no ofrece dictado en el dispositivo.',
  ],
  speech: [
    'On-device dictation did not finish. Try again or type the instruction.',
    'No se completó el dictado en el dispositivo. Vuelva a intentarlo o escriba la instrucción.',
  ],
  starting: ['Waiting for permission…', 'Esperando permiso…'],
  shutter: ['Capture photo', 'Capturar foto'],
  listening: ['Listening on this device…', 'Escuchando en este dispositivo…'],
  preview: ['Camera preview', 'Vista previa de la cámara'],
  cues: ['Countdown beeps', 'Pitidos de cuenta regresiva'],
  countdown: ['Recording starts in', 'La grabación comienza en'],
  silent: [
    'Silent video · 3-second countdown · stops at 59 seconds',
    'Video sin sonido · cuenta regresiva de 3 segundos · se detiene a los 59 segundos',
  ],
  recording: ['Recording', 'Grabando'],
  stop: ['Stop recording', 'Detener grabación'],
  done: ['Finish dictation', 'Finalizar dictado'],
  cancel: ['Cancel', 'Cancelar'],
  working: ['Preparing your preview…', 'Preparando la vista previa…'],
  unavailable: [
    'This camera could not start or finish. Check access or choose a finished file.',
    'La cámara no pudo iniciar o terminar. Revise los permisos o elija un archivo finalizado.',
  ],
  selectInstead: [
    'Recording is unavailable. Choose a finished clip instead.',
    'La grabación no está disponible. Elija un clip finalizado.',
  ],
  retrySend: ['Resume transfer', 'Reanudar envío'],
  interrupted: [
    'The last part is unconfirmed. Resume to check the same transfer.',
    'La última parte está sin confirmar. Reanude para verificar el mismo envío.',
  ],
  send: ['Send to desktop', 'Enviar al escritorio'],
  sending: ['Sending part', 'Enviando parte'],
  of: ['of', 'de'],
  file: [
    'Check the file type, size and duration. Choose a smaller photo or a finished video.',
    'Revise el tipo, tamaño y duración del archivo. Elija una foto más pequeña o un video finalizado.',
  ],
  rejected: [
    'This file could not be verified. Close the code in Procedures and use a new code with another file.',
    'No se pudo verificar el archivo. Cierre el código en Procedimientos y use uno nuevo con otro archivo.',
  ],
  review: ['Review transfer', 'Revisar envío'],
  reviewHeading: ['Check before sending', 'Revise antes de enviar'],
  privacy: [
    'Keep private information out of view. Camera clips are silent. Selected videos may include audio and metadata.',
    'No incluya información privada en la imagen. Los clips de cámara no tienen sonido. Los videos seleccionados pueden incluir audio y metadatos.',
  ],
  purpose: [
    'Only your paired desktop can receive this material. Continue there to save and request approval.',
    'Solo su escritorio vinculado puede recibir este material. Continúe allí para guardar y solicitar aprobación.',
  ],
  limit: [
    'Check the available space. Remove a file or split these steps into separate transfers.',
    'Revise el espacio disponible. Quite un archivo o divida los pasos en envíos separados.',
  ],
  title: [
    'Give each new step a short title, up to 96 printable characters.',
    'Asigne a cada paso nuevo un título de hasta 96 caracteres imprimibles.',
  ],
  characters: ['characters left for this step', 'caracteres disponibles para este paso'],
  words: [
    'Use printable characters and keep within the remaining space for this step.',
    'Use caracteres imprimibles sin superar el espacio disponible para este paso.',
  ],
  empty: [
    'Add an instruction, a photo or a clip to each step.',
    'Agregue una instrucción, una foto o un clip a cada paso.',
  ],
  caption: [
    'Describe each photo or video in its caption.',
    'Describa cada foto o video en el campo de descripción.',
  ],
  space: ['Files available', 'Archivos disponibles'],
  used: ['MiB used', 'MiB utilizados'],
  edit: ['Edit', 'Editar'],
  ended: ['Capture ended', 'Captura finalizada'],
} as const;
export type Label = keyof typeof labels;
export const Locale = createContext<InterfaceLocale>('en');
export const labelFor = (language: InterfaceLocale, key: Label) => pairLabel(language, labels[key]);
export const useLabel = () => {
  const language = useContext(Locale);
  return (key: Label) => labelFor(language, key);
};
