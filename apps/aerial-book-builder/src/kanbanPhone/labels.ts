import { useHandheld } from '../handheld/language';
import { coreLabel, pairLabel } from '../localization/core';
import type { Notice } from './requests';

const controls = {
  'Custom field 1': 'Campo personalizado 1',
  'Custom field 2': 'Campo personalizado 2',
  'Custom field 1 label': 'Etiqueta del campo personalizado 1',
  'Custom field 2 label': 'Etiqueta del campo personalizado 2',
  'Print language': 'Idioma de impresión',
  'Custom header color': 'Color de encabezado personalizado',
  'Header text color': 'Color del texto del encabezado',
  'Use up to 25 characters for each custom field.':
    'Use hasta 25 caracteres por campo personalizado.',
  'Choose a six-digit header color and readable black or white text.':
    'Elija un color de encabezado de seis dígitos y texto legible en blanco o negro.',
  'Date ordered': 'Fecha del pedido',
  'PO number': 'N.º de orden de compra',
  'Delivery date': 'Fecha de entrega',
  'Job or move': 'Trabajo o traslado',
  'Email subject': 'Asunto del correo',
  'Email message': 'Mensaje del correo',
  'Second email': 'Segundo correo',
  'Second email subject': 'Asunto del segundo correo',
  'Second email message': 'Mensaje del segundo correo',
  'Second CC': 'CC del segundo correo',
  'Second BCC': 'CCO del segundo correo',
  'Email template': 'Plantilla de correo',
  'Primary email': 'Correo principal',
  'Add a second email before choosing its code.':
    'Agregue un segundo correo antes de elegir su código.',
  'Use up to 8 different addresses in each list, separated by commas.':
    'Use hasta 8 direcciones distintas en cada lista, separadas por comas.',
  'The part, quantity and order reminder stay in the email.':
    'El correo conservará la pieza, la cantidad y el recordatorio sobre el pedido.',
  'Kanban cards': 'Tarjetas Kanban',
  'Staff access': 'Acceso del personal',
  'New card': 'Nueva tarjeta',
  'Edit card': 'Editar tarjeta',
  'Enter a new card ID or scan an existing bin label. A Windows account with Kanban supervision is required.':
    'Escribe un ID nuevo o escanea la etiqueta de un contenedor. Se requiere una cuenta de Windows con supervisión de Kanban.',
  'Card ID': 'ID de tarjeta',
  'Scan bin label': 'Escanear etiqueta',
  'Open card': 'Abrir tarjeta',
  'Check ID': 'Verificar ID',
  'Use up to 31 letters, numbers, periods, underscores or hyphens. Start with a letter or number.':
    'Usa hasta 31 letras, números, puntos, guiones bajos o guiones. Empieza con una letra o un número.',
  'Use a staff phone in a private area. Work stays in this tab until you save or leave.':
    'Usa un teléfono del personal en un área privada. El trabajo permanece en esta pestaña hasta que guardes o salgas.',
  'Checking access…': 'Verificando acceso…',
  'Checking card…': 'Verificando tarjeta…',
  'Saving…': 'Guardando…',
  'Part and location': 'Pieza y ubicación',
  Replenishment: 'Reposición',
  Photo: 'Foto',
  'Card details': 'Datos de la tarjeta',
  'Part number': 'Número de pieza',
  Description: 'Descripción',
  Purpose: 'Propósito',
  'Stock unit': 'Unidad de inventario',
  Area: 'Área',
  Bin: 'Contenedor',
  'Second bin': 'Segundo contenedor',
  Trigger: 'Punto de pedido',
  Refill: 'Reposición',
  Method: 'Método',
  Source: 'Origen',
  Buy: 'Comprar',
  Make: 'Fabricar',
  Move: 'Trasladar',
  'Order when this many remain': 'Pedir cuando queden',
  'Replenish this many': 'Cantidad a reponer',
  'Purchase quantity': 'Cantidad de compra',
  'Purchase unit': 'Unidad de compra',
  'Lead days': 'Días de entrega',
  SOP: 'Procedimiento',
  'Second SOP': 'Segundo procedimiento',
  Template: 'Plantilla',
  Standard: 'Estándar',
  'Write-on': 'Para escribir',
  'Band color': 'Color de la franja',
  'Match supply action': 'Según la acción',
  Blue: 'Azul',
  Amber: 'Ámbar',
  Green: 'Verde',
  Red: 'Rojo',
  Violet: 'Violeta',
  Black: 'Negro',
  White: 'Blanco',
  Automatic: 'Automático',
  'Header color': 'Color del encabezado',
  'Destination area': 'Área de destino',
  Price: 'Precio',
  Requested: 'Solicitado',
  Refilled: 'Repuesto',
  'Pull QR': 'QR de reposición',
  'View SOP': 'Ver procedimiento',
  'View second SOP': 'Ver segundo procedimiento',
  Supplier: 'Proveedor',
  'Supplier item': 'Artículo del proveedor',
  'Code 39': 'Código 39',
  'Code 128': 'Código 128',
  'Barcode format': 'Formato de código de barras',
  'Print barcode on bin labels': 'Imprimir el código de barras en las etiquetas de contenedor',
  Tags: 'Etiquetas',
  'Separate tags with commas.': 'Separa las etiquetas con comas.',
  'Restricted tags': 'Etiquetas restringidas',
  'Printed labels': 'Rótulos impresos',
  'Trigger label': 'Rótulo del punto de pedido',
  'Refill label': 'Rótulo de reposición',
  'Source label': 'Rótulo del origen',
  'Purchase label': 'Rótulo de compra',
  'Supplier details': 'Datos del proveedor',
  Email: 'Correo',
  CC: 'CC',
  BCC: 'CCO',
  'Supplier links': 'Enlaces del proveedor',
  'Supplier link': 'Enlace del proveedor',
  'Second link': 'Segundo enlace',
  Freight: 'Flete',
  Currency: 'Moneda',
  'Quoted price': 'Precio cotizado',
  'Only a buyer can edit these details. No message or order is sent. Separate recipients with commas.':
    'Solo un comprador puede editar estos datos. No se envían mensajes ni pedidos. Separa los destinatarios con comas.',
  'Switching from Buy removes purchase quantities, supplier terms and supplier QR actions. Check the changes before saving.':
    'Al cambiar de Comprar se quitan las cantidades de compra, los datos del proveedor y sus acciones QR. Revisa los cambios antes de guardar.',
  'Take photo': 'Tomar foto',
  'Choose photo': 'Elegir foto',
  'Photo description': 'Descripción de la foto',
  'Remove photo': 'Quitar foto',
  'Reading photo…': 'Leyendo foto…',
  'Use a clear photo of this part. Public image search is available on the desktop.':
    'Usa una foto clara de la pieza. La búsqueda de imágenes públicas está en la computadora.',
  Status: 'Estado',
  Active: 'Activa',
  Retired: 'Retirada',
  Part: 'Pieza',
  'Change note': 'Motivo del cambio',
  'Review card': 'Revisar tarjeta',
  'Edit details': 'Editar datos',
  Current: 'Actual',
  Proposed: 'Propuesta',
  Field: 'Campo',
  'I checked the photo, quantities, location, supplier details and QR action.':
    'Verifiqué la foto, las cantidades, la ubicación, los datos del proveedor y la acción del QR.',
  'A different supervisor must approve this card before printing.':
    'Otro supervisor debe aprobar esta tarjeta antes de imprimir.',
  'This saves a released version. Print and replace the labels at the workstation.':
    'Se guardará una versión publicada. Imprime y reemplaza las etiquetas en la computadora.',
  'Send for review': 'Enviar a revisión',
  'Save released card': 'Guardar tarjeta publicada',
  'Review submission': 'Solicitud de revisión',
  'Saved version': 'Versión guardada',
  'Verify original save': 'Verificar guardado original',
  'The reply is uncertain. Verify the original save with the same account before making another change.':
    'No se confirmó la respuesta. Verifica el guardado original con la misma cuenta antes de otro cambio.',
  'Open another card': 'Abrir otra tarjeta',
  'Discard draft': 'Descartar borrador',
  'Keep editing': 'Seguir editando',
  'Discard unsaved changes?': '¿Descartar los cambios sin guardar?',
  Close: 'Cerrar',
  'Check again': 'Verificar de nuevo',
  'Card closed': 'Tarjeta cerrada',
  'Open the staff code again to continue.': 'Abre el código del personal de nuevo para continuar.',
  'Check card history before starting again if you were saving.':
    'Si estabas guardando, consulta el historial de la tarjeta antes de volver a empezar.',
  'Finish at a workstation. No order or email was sent.':
    'Termina en una computadora. No se envió ningún pedido ni correo.',
  'The photo is removed.': 'Se quitó la foto.',
  'Scan the printed QR with the camera or type the ID.':
    'Escanea el QR impreso con la cámara o escribe el ID.',
} as const;

const issues = {
  access: [
    'Check Windows sign-in, supervisor access and purchasing permission for supplier cards.',
    'Verifica el inicio de sesión de Windows, el permiso de supervisor y el de compras para tarjetas con proveedor.',
  ],
  invalid: [
    'Check the required fields, quantities and change note.',
    'Verifica los campos obligatorios, las cantidades y el motivo del cambio.',
  ],
  changed: [
    'The ID, version or access rules changed. Check the current card at the workstation.',
    'El ID, la versión o las reglas de acceso cambiaron. Verifica la tarjeta vigente en la computadora.',
  ],
  pending: [
    'A proposal is waiting for review at the workstation.',
    'Hay una propuesta pendiente de revisión en la computadora.',
  ],
  pull: [
    'Complete the open refill before editing.',
    'Completa la reposición pendiente antes de editar.',
  ],
  link: [
    'Check the approved procedure and your access to it.',
    'Verifica el procedimiento aprobado y tu acceso.',
  ],
  large: ['Choose a smaller photo.', 'Elige una foto más pequeña.'],
  retry: [
    'Check the staff network and try again.',
    'Verifica la red del personal y vuelve a intentarlo.',
  ],
  switch: [
    'The account or service changed. Open the staff code again.',
    'La cuenta o el servicio cambiaron. Abre de nuevo el código del personal.',
  ],
  empty: [
    'Change at least one field before reviewing.',
    'Modifica al menos un campo antes de revisar.',
  ],
  number: [
    'Check the card ID or use a current bin label.',
    'Verifica el ID de la tarjeta o usa una etiqueta vigente.',
  ],
  photo: ['Choose a PNG or JPEG photo up to 10 MB.', 'Elige una foto PNG o JPEG de hasta 10 MB.'],
  expired: [
    'This private view expired. Open the code again.',
    'Esta vista privada venció. Abre de nuevo el código.',
  ],
} satisfies Record<Notice, [string, string]>;

export type Label = keyof typeof controls;
export function useWords() {
  const { language } = useHandheld();
  const es = language === 'es';
  const t = (key: Label) => (es ? controls[key] : coreLabel(language, key));
  const issue = (key: Notice) => pairLabel(language, issues[key]);
  // Only UI-owned enumerations are translated. User-entered values stay literal.
  const choice = (value: string) => (Object.hasOwn(controls, value) ? t(value as Label) : value);
  return { t, issue, choice, es };
}
