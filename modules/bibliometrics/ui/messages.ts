import type { UiMessages } from '@scorpion/contracts';

// The texts of bibliometrics: the section "Publications" of the service page and the indicator picker of its settings. The name
// of a citation source comes from the API (`citations.source`, a registry label), never from here. No word names the instance or a
// role. A text that depends on a number has one key per plural form (`.one`, `.other`).
export const messages: UiMessages = {
  en: {
    'admin.settings.module.bibliometrics': 'Publications and citations',

    'biblio.section.title': 'Publications',
    'biblio.section.loading': 'Loading the publications …',
    'biblio.section.loadFailed': 'The publications could not be loaded.',
    'biblio.section.retry': 'Try again',
    'biblio.section.empty': 'No publications yet.',
    'biblio.section.caption': 'Publications of {name}',
    'biblio.totalNone': 'No citation counts yet.',
    'biblio.total.one': '{total} citation, {found} of {of} publications found',
    'biblio.total.other': '{total} citations, {found} of {of} publications found',
    'biblio.col.publication': 'Publication',
    'biblio.col.citations': 'Citations',
    'biblio.authors.etAl': '{first} et al.',
    'biblio.title.unknown': 'Title not yet known',
    'biblio.title.notFound': 'doi.org does not know this DOI',
    'biblio.doi': 'DOI {doi}',
    'biblio.count.asOf': 'as of {date}',
    'biblio.count.notFound': 'not found in {source}',
    'biblio.count.unknown': 'not counted yet',
    'biblio.history.show': 'Citation history of {title}',
    'biblio.history.showShort': 'History',
    'biblio.history.hide': 'Hide the history',
    'biblio.history.label': 'Citations of {title} over time',
    'biblio.history.loading': 'Loading the history …',
    'biblio.history.failed': 'The history could not be loaded.',
    'biblio.history.empty': 'No counts yet.',
    'biblio.history.series': 'Citations',

    'biblio.add.title': 'Add a publication',
    'biblio.add.doi': 'DOI',
    'biblio.add.hint': 'For example 10.1234/abc or https://doi.org/10.1234/abc.',
    'biblio.add.submit': 'Add publication',
    'biblio.add.added': '{title} was added.',
    'biblio.add.duplicate': 'This service lists this DOI already.',
    'biblio.add.invalid': 'This is not a DOI.',
    'biblio.remove': 'Remove {title}',
    'biblio.remove.short': 'Remove',
    'biblio.remove.confirmTitle': 'Remove {title}?',
    'biblio.remove.confirmMessage':
      'The publication is removed from this service. Its citation history stays with the DOI.',
    'biblio.remove.confirm': 'Remove',
    'biblio.remove.done': '{title} was removed.',
    'biblio.forbidden': 'You may not change the publications of this service.',
    'biblio.gone': 'This publication or service no longer exists.',

    'biblio.undated.one':
      '1 publication has no month of publication. Give it with “Set the month”, so it counts in the Publications KPI.',
    'biblio.undated.other':
      '{count} publications have no month of publication. Give it with “Set the month”, so they count in the Publications KPI.',
    'biblio.date.given': 'Date given by the provider',
    'biblio.date.missing': 'Month of publication not known',
    'biblio.date.set': 'Set the month {title} was published',
    'biblio.date.setShort': 'Set the month',
    'biblio.date.change': 'Change the date of {title}',
    'biblio.date.changeShort': 'Change the date',
    'biblio.date.label': 'Month of publication of {title}',
    'biblio.date.save': 'Save the month',
    'biblio.date.reset': 'Use the date from doi.org',
    'biblio.date.cancel': 'Cancel',
    'biblio.date.saved': 'The date of {title} was saved.',
    'biblio.date.invalid': 'Enter a month like 2020-09, not after this month.',
    'biblio.check.submit': 'Check citations now',
    'biblio.check.queued':
      'The check is queued. The counts appear here when it has run; reload the page in a minute.',
    'biblio.check.wait.one': 'The citations were checked recently. Try again in {count} minute.',
    'biblio.check.wait.other': 'The citations were checked recently. Try again in {count} minutes.',
    'biblio.check.off': 'Citation lookups are turned off on this instance.',
    'biblio.check.notOptedIn':
      'Citations can be checked once the provider allows citation lookups.',

    'biblio.retrieval.title': 'Citation lookups',
    'biblio.retrieval.on':
      'The provider allows citation lookups for this service. Its citations are collected on the 1st of each month and written to its Bibliographic KPIs.',
    'biblio.retrieval.off':
      'The provider has not allowed citation lookups for this service. Its citations are not collected, and no Bibliographic KPI is written for it.',
    'biblio.retrieval.toggle': 'Allow citation lookups for this service',
    'biblio.retrieval.hint':
      'Only the DOIs of this service are sent to the citation source. Counts stored so far stay when you stop the lookups.',
    'biblio.retrieval.allowed': 'Citation lookups are now allowed for this service.',
    'biblio.retrieval.stopped': 'Citation lookups are now stopped for this service.',
    'biblio.retrieval.forbidden': 'Only a manager of the provider can change this.',

    'biblio.picker.loading': 'Loading the indicators …',
    'biblio.picker.failed': 'The indicators could not be loaded.',
    'biblio.picker.none': 'No KPI',
    'biblio.picker.empty':
      'There is no numeric indicator in the category Bibliographic yet. Create one under Indicators first.',
    'biblio.picker.missing': 'The saved indicator is not numeric and Bibliographic any more',
  },
  de: {
    'admin.settings.module.bibliometrics': 'Publikationen und Zitationen',

    'biblio.section.title': 'Publikationen',
    'biblio.section.loading': 'Publikationen werden geladen …',
    'biblio.section.loadFailed': 'Die Publikationen konnten nicht geladen werden.',
    'biblio.section.retry': 'Erneut versuchen',
    'biblio.section.empty': 'Noch keine Publikationen.',
    'biblio.section.caption': 'Publikationen von {name}',
    'biblio.totalNone': 'Noch keine Zitationszahlen.',
    'biblio.total.one': '{total} Zitation, {found} von {of} Publikationen gefunden',
    'biblio.total.other': '{total} Zitationen, {found} von {of} Publikationen gefunden',
    'biblio.col.publication': 'Publikation',
    'biblio.col.citations': 'Zitationen',
    'biblio.authors.etAl': '{first} et al.',
    'biblio.title.unknown': 'Titel noch nicht bekannt',
    'biblio.title.notFound': 'doi.org kennt diesen DOI nicht',
    'biblio.doi': 'DOI {doi}',
    'biblio.count.asOf': 'Stand {date}',
    'biblio.count.notFound': 'nicht in {source} gefunden',
    'biblio.count.unknown': 'noch nicht gezählt',
    'biblio.history.show': 'Zitationsverlauf von {title}',
    'biblio.history.showShort': 'Verlauf',
    'biblio.history.hide': 'Verlauf ausblenden',
    'biblio.history.label': 'Zitationen von {title} im Zeitverlauf',
    'biblio.history.loading': 'Verlauf wird geladen …',
    'biblio.history.failed': 'Der Verlauf konnte nicht geladen werden.',
    'biblio.history.empty': 'Noch keine Zählungen.',
    'biblio.history.series': 'Zitationen',

    'biblio.add.title': 'Publikation hinzufügen',
    'biblio.add.doi': 'DOI',
    'biblio.add.hint': 'Zum Beispiel 10.1234/abc oder https://doi.org/10.1234/abc.',
    'biblio.add.submit': 'Publikation hinzufügen',
    'biblio.add.added': '{title} wurde hinzugefügt.',
    'biblio.add.duplicate': 'Dieser Dienst führt diesen DOI bereits.',
    'biblio.add.invalid': 'Das ist kein DOI.',
    'biblio.remove': '{title} entfernen',
    'biblio.remove.short': 'Entfernen',
    'biblio.remove.confirmTitle': '{title} entfernen?',
    'biblio.remove.confirmMessage':
      'Die Publikation wird von diesem Dienst entfernt. Ihr Zitationsverlauf bleibt beim DOI.',
    'biblio.remove.confirm': 'Entfernen',
    'biblio.remove.done': '{title} wurde entfernt.',
    'biblio.forbidden': 'Sie dürfen die Publikationen dieses Dienstes nicht ändern.',
    'biblio.gone': 'Diese Publikation oder dieser Dienst existiert nicht mehr.',

    'biblio.undated.one':
      '1 Publikation hat keinen Erscheinungsmonat. Geben Sie ihn mit „Monat angeben“ an, damit sie im Publikations-KPI zählt.',
    'biblio.undated.other':
      '{count} Publikationen haben keinen Erscheinungsmonat. Geben Sie ihn mit „Monat angeben“ an, damit sie im Publikations-KPI zählen.',
    'biblio.date.given': 'Datum vom Anbieter angegeben',
    'biblio.date.missing': 'Erscheinungsmonat nicht bekannt',
    'biblio.date.set': 'Erscheinungsmonat von {title} angeben',
    'biblio.date.setShort': 'Monat angeben',
    'biblio.date.change': 'Datum von {title} ändern',
    'biblio.date.changeShort': 'Datum ändern',
    'biblio.date.label': 'Erscheinungsmonat von {title}',
    'biblio.date.save': 'Monat speichern',
    'biblio.date.reset': 'Datum von doi.org verwenden',
    'biblio.date.cancel': 'Abbrechen',
    'biblio.date.saved': 'Das Datum von {title} wurde gespeichert.',
    'biblio.date.invalid': 'Geben Sie einen Monat wie 2020-09 an, nicht nach dem aktuellen Monat.',
    'biblio.check.submit': 'Zitationen jetzt prüfen',
    'biblio.check.queued':
      'Die Prüfung ist eingereiht. Die Zahlen erscheinen hier, sobald sie gelaufen ist; laden Sie die Seite in einer Minute neu.',
    'biblio.check.wait.one':
      'Die Zitationen wurden gerade geprüft. Versuchen Sie es in {count} Minute erneut.',
    'biblio.check.wait.other':
      'Die Zitationen wurden gerade geprüft. Versuchen Sie es in {count} Minuten erneut.',
    'biblio.check.off': 'Die Abfrage von Zitationen ist auf dieser Instanz ausgeschaltet.',
    'biblio.check.notOptedIn':
      'Zitationen können geprüft werden, sobald der Anbieter die Abfrage von Zitationen erlaubt.',

    'biblio.retrieval.title': 'Abfrage von Zitationen',
    'biblio.retrieval.on':
      'Der Anbieter erlaubt die Abfrage von Zitationen für diesen Dienst. Seine Zitationen werden am 1. jedes Monats abgefragt und in seine bibliographischen KPIs geschrieben.',
    'biblio.retrieval.off':
      'Der Anbieter hat die Abfrage von Zitationen für diesen Dienst nicht erlaubt. Seine Zitationen werden nicht abgefragt, und für ihn wird kein bibliographischer KPI geschrieben.',
    'biblio.retrieval.toggle': 'Abfrage von Zitationen für diesen Dienst erlauben',
    'biblio.retrieval.hint':
      'Nur die DOIs dieses Dienstes werden an die Zitationsquelle gesendet. Bisher gespeicherte Zahlen bleiben erhalten, wenn Sie die Abfrage beenden.',
    'biblio.retrieval.allowed': 'Die Abfrage von Zitationen ist für diesen Dienst jetzt erlaubt.',
    'biblio.retrieval.stopped': 'Die Abfrage von Zitationen ist für diesen Dienst jetzt beendet.',
    'biblio.retrieval.forbidden':
      'Nur eine Managerin oder ein Manager des Anbieters kann das ändern.',

    'biblio.picker.loading': 'Indikatoren werden geladen …',
    'biblio.picker.failed': 'Die Indikatoren konnten nicht geladen werden.',
    'biblio.picker.none': 'Kein KPI',
    'biblio.picker.empty':
      'Es gibt noch keinen numerischen Indikator in der Kategorie Bibliographic. Legen Sie zuerst unter Indikatoren einen an.',
    'biblio.picker.missing':
      'Der gespeicherte Indikator ist nicht mehr numerisch und bibliographisch',
  },
};
