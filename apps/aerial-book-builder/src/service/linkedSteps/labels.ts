const en = {
  read: 'Read here',
  close: 'Close reference',
  reference: 'Reference only',
  parent: 'Your instruction',
  help: 'Reading this reference records no work. Keep your results and feedback with the original instruction.',
  language: 'Reference language',
  retry: 'Refresh reference',
  unavailable:
    'This approved revision could not be opened. Check the revision and your access with a supervisor.',
  cycle: 'This revision is already open. Return to it to continue.',
};

const es: typeof en = {
  read: 'Leer aquí',
  close: 'Cerrar referencia',
  reference: 'Solo consulta',
  parent: 'Su instrucción',
  help: 'Consultar esta referencia no registra trabajo. Anote los resultados y comentarios en la instrucción original.',
  language: 'Idioma de la referencia',
  retry: 'Actualizar referencia',
  unavailable:
    'No se pudo abrir esta revisión aprobada. Consulte la revisión y su acceso con un supervisor.',
  cycle: 'Esta revisión ya está abierta. Vuelva a ella para continuar.',
};

const fr: typeof en = {
  read: 'Lire ici',
  close: 'Fermer la référence',
  reference: 'Consultation uniquement',
  parent: 'Votre instruction',
  help: 'La consultation de cette référence n’enregistre aucun travail. Saisissez vos résultats et commentaires dans l’instruction initiale.',
  language: 'Langue de la référence',
  retry: 'Actualiser la référence',
  unavailable:
    'Impossible d’ouvrir cette révision approuvée. Vérifiez la révision et votre accès avec un responsable.',
  cycle: 'Cette révision est déjà ouverte. Revenez à cette révision pour continuer.',
};

export function linkLabels(locale: string) {
  return locale === 'es' ? es : locale === 'fr' ? fr : en;
}
