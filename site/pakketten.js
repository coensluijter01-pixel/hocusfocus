// Kant-en-klare pakketten voor "Altijd toegestaan".
// Een adres geldt ook voor alles eronder: magister.net staat ook school.magister.net toe.
// Daarom zo smal mogelijk: google.com zou heel Google (ook Zoeken) vrijgeven.
// Inlogpagina's van Microsoft, Google en Entree staan al in de extensie en hoeven hier niet bij.
// Tegengehouden websites ziet de docent in het lokaal, met een knop om ze toe te staan.
export const PAKKETTEN = [
  { id: 'classroom', name: 'Google Classroom', detail: 'Classroom, Docs, Drive en Formulieren',
    hosts: ['classroom.google.com', 'docs.google.com', 'drive.google.com', 'forms.gle', 'sites.google.com'] },
  { id: 'm365', name: 'Microsoft 365', detail: 'Teams, OneDrive, Word, Forms en OneNote',
    hosts: ['office.com', 'microsoft365.com', 'cloud.microsoft', 'teams.microsoft.com', 'teams.live.com',
            'sharepoint.com', 'onedrive.live.com', 'forms.office.com', 'forms.microsoft.com', 'onenote.com',
            'officeapps.live.com'] },
  { id: 'magister', name: 'Magister', hosts: ['magister.net', 'magister.nl'] },     // magister.net stuurt door naar www.magister.nl
  { id: 'somtoday', name: 'Somtoday', hosts: ['somtoday.nl'] },
  { id: 'zermelo', name: 'Zermelo', hosts: ['zportal.nl'] },
  { id: 'noordhoff', name: 'Noordhoff', hosts: ['noordhoff.nl'] },
  { id: 'malmberg', name: 'Malmberg', hosts: ['malmberg.nl'] },
  { id: 'thieme', name: 'ThiemeMeulenhoff', hosts: ['thiememeulenhoff.nl'] },
  { id: 'boom', name: 'Boom voortgezet onderwijs', hosts: ['boom.nl'] },
  { id: 'studygo', name: 'StudyGo (Wrts)', hosts: ['studygo.com', 'wrts.nl'] },
  { id: 'learnbeat', name: 'Learnbeat', hosts: ['learnbeat.nl'] },
  { id: 'wikiwijs', name: 'Wikiwijs', hosts: ['wikiwijs.nl'] },
  { id: 'quiz', name: 'Quizzen in de klas', detail: 'Kahoot!, Quizlet, Mentimeter, Wooclap, Socrative, Gimkit en Blooket',
    hosts: ['kahoot.it', 'kahoot.com', 'quizlet.com', 'menti.com', 'mentimeter.com', 'wooclap.com',
            'socrative.com', 'gimkit.com', 'blooket.com'] },
  { id: 'padlet', name: 'Padlet', hosts: ['padlet.com'] },
  { id: 'wiskunde', name: 'GeoGebra en Desmos', hosts: ['geogebra.org', 'desmos.com'] },
  { id: 'npo', name: 'Schooltv, NPO Kennis en Jeugdjournaal', hosts: ['schooltv.nl', 'npokennis.nl', 'jeugdjournaal.nl'] },
  { id: 'canva', name: 'Canva', hosts: ['canva.com'] },
  { id: 'youtube', name: 'YouTube', detail: 'Let op: daarmee mag heel YouTube', hosts: ['youtube.com', 'youtu.be', 'youtube-nocookie.com'] },
];
