import { StoryboardProject } from '../types/studio';

export const SAMPLE_POLITICAL_PROJECT: StoryboardProject = {
  id: 'sample_delimitation_2026',
  title: 'Delimitation 2026: Kya Badal Jayega?',
  topic: 'Delimitation Commission 2026 India Political Explainer',
  niche: 'political',
  visualStyle: 'documentary',
  aspectRatio: '16:9',
  language: 'hinglish',
  createdAt: new Date().toISOString(),
  viralHooks: [
    {
      angle: 'Shocking Shift',
      text: 'Kya aap jaante hain ki 2026 ke baad sirf ek constitutional formula poore desh ki Lok Sabha seats ka balance badal sakta hai?',
    },
    {
      angle: 'Regional Debate',
      text: 'South India ke states ko dar hai ki population control karne ki saza unhe kam Parliament seats se mil sakti hai—par sach kya hai?',
    },
    {
      angle: 'Direct Number Hook',
      text: '543 se 848 seats—aakhir kaise decide hota hai ki aapke shehar se kitne MPs chun kar aayenge?',
    },
  ],
  thumbnail: {
    headlineText: '543 SE 848 SEATS?',
    subText: '2026 Delimitation Explained',
    visualConcept: 'Split Parliament silhouette with bold upward arrow on left and India map boundary highlight on right.',
    colorTip: 'Deep charcoal backdrop (#13161C) with warm amber number highlight (#F59E0B) and crisp white headline.',
  },
  policyGuide: {
    disclosureRecommended: false,
    recommendedCategory: 'Education / News & Politics (Neutral Explainer)',
    monetizationSafetyNotes: [
      'Uses balanced constitutional history and public census data without partisan bias.',
      'Corner source tags (Constitution Art. 82, ECI) help qualify for full advertiser-friendly status.',
      'Pair with your Studio-Enhanced voice or AI voice + background music for high YPP originality.',
    ],
  },
  scenes: [
    {
      id: 'sample_s1',
      sceneNumber: 1,
      chapterTitle: 'The 2026 Question',
      durationSec: 6.5,
      narration:
        'क्या आपने सोचा है कि 2026 के बाद भारत की लोकसभा सीटें 543 से बढ़कर 800 के पार क्यों जा सकती हैं?',
      deliveryCue: 'Curious, crisp opening hook — pause slightly before 800',
      onScreenKeywords: ['Article 82', 'Lok Sabha Seats', '2026 Freeze End'],
      sourceCitation: 'Source: Constitution Art. 82',
      visualType: 'hook_title',
      visualData: {
        headline: 'Can One Formula Reshape Parliament?',
        subheadline: 'Understanding India’s post-2026 Delimitation freeze and what the Constitution says.',
        statNumber: '543+',
        statLabel: 'Lok Sabha Seats Frozen Since 1976',
        bulletPoints: [
          'Every census triggers boundary & seat review under Article 82',
          '84th Amendment froze total seats until the first census after 2026',
          'North vs South representation balance is the core debate',
        ],
        imageQuery: 'Parliament House New Delhi India',
      },
    },
    {
      id: 'sample_s2',
      sceneNumber: 2,
      chapterTitle: 'Constitutional Freeze',
      durationSec: 7.5,
      narration:
        '1976 के 42वें संशोधन ने सीटों की संख्या को 1971 की जनगणना पर रोक दिया था, ताकि परिवार नियोजन करने वाले राज्यों को नुकसान न हो।',
      deliveryCue: 'Steady documentary tone, emphasize 1971 census',
      onScreenKeywords: ['42nd Amendment', '1971 Census Base'],
      sourceCitation: 'Source: 84th Constitutional Amendment',
      visualType: 'news_clipping',
      visualData: {
        publicationName: 'CONSTITUTIONAL ARCHIVE · BRIEFING',
        publicationDate: '1976 – 2026 FREEZE',
        quote: 'Seats were frozen at the 1971 population baseline so states stabilizing population growth would not lose representation.',
        highlightPhrase: '1971 population baseline',
        attribution: 'Parliamentary Record (42nd & 84th Amendments)',
        bulletPoints: [
          '1971 Census locked state-wise Lok Sabha seat share for 50 years',
          'Goal: Reward states implementing health & population control',
          '2002 Commission only redrew boundaries without raising 543 cap',
        ],
        imageQuery: 'Constitution of India',
      },
    },
    {
      id: 'sample_s3',
      sceneNumber: 3,
      chapterTitle: 'How Seats Shift',
      durationSec: 7.0,
      narration:
        'अगर सिर्फ नई जनसंख्या के आधार पर सीटें बांटी गईं, तो बड़े उत्तरी राज्यों की हिस्सेदारी तेजी से बढ़ेगी जबकि दक्षिणी राज्यों का प्रतिशत घट सकता है।',
      deliveryCue: 'Analytical pace while numbers animate',
      onScreenKeywords: ['Population Ratio', 'Projected Seat Share'],
      sourceCitation: 'Source: Census Projection Estimates',
      visualType: 'bar_chart',
      visualData: {
        chartTitle: 'Illustrative Representation Shift (Seats)',
        unit: '',
        bars: [
          { label: '1971 Freeze', value: 543, highlight: false },
          { label: 'Pro-Rata Model', value: 753, highlight: false },
          { label: 'Projected Cap', value: 848, highlight: true },
        ],
        bulletPoints: [
          'New Parliament building Lok Sabha chamber seats up to 888',
          'Pure population formula raises share of UP, Bihar, MP & Rajasthan',
          'Southern states seek weightage for GDP & demographic progress',
        ],
      },
    },
    {
      id: 'sample_s4',
      sceneNumber: 4,
      chapterTitle: 'Historical Timeline',
      durationSec: 7.0,
      narration:
        'भारत में अब तक चार बार परिसीमन आयोग बना है—1952, 1963, 1973 और आखिरी बार 2002 में, जिसने सिर्फ सीमाएं बदली थीं।',
      deliveryCue: 'Clear beat on each year',
      onScreenKeywords: ['4 Commissions', 'Boundary Redraw'],
      sourceCitation: 'Source: Election Commission of India',
      visualType: 'timeline',
      visualData: {
        timelineTitle: 'India’s Delimitation Milestones',
        events: [
          { year: '1952', label: 'First Commission Established' },
          { year: '1976', label: 'Total Seats Frozen Till 2000' },
          { year: '2002', label: 'Freeze Extended Post-2026' },
          { year: '2026+', label: 'Next Census Review Window' },
        ],
        bulletPoints: [
          'Delimitation orders carry force of law and cannot be challenged in court',
          'SC/ST reserved seats also adjust with demographic shifts',
        ],
      },
    },
    {
      id: 'sample_s5',
      sceneNumber: 5,
      chapterTitle: 'Balanced Way Forward',
      durationSec: 7.5,
      narration:
        'इसीलिए विशेषज्ञ ऐसे फॉर्मूले की बात करते हैं जहां एक तरफ बढ़ती आबादी को न्याय मिले, और दूसरी तरफ कम आबादी वाले राज्यों का वजन भी सुरक्षित रहे।',
      deliveryCue: 'Balanced, thoughtful conclusion',
      onScreenKeywords: ['Weighted Formula', 'Federal Balance'],
      sourceCitation: 'Source: Constitutional Policy Brief',
      visualType: 'comparison',
      visualData: {
        leftTitle: 'Population Principle',
        leftPoints: [
          'Equal citizen-to-MP ratio across states',
          'Reflects urban & northern demographic growth',
          'One citizen, one equal vote value',
        ],
        rightTitle: 'Federal Safeguard',
        rightPoints: [
          'Protects states with high literacy & health gains',
          'Maintains proportional regional voice',
          'Weighted Rajya Sabha or capped seat growth',
        ],
      },
    },
  ],
};

export const SAMPLE_STUDY_PROJECT: StoryboardProject = {
  id: 'sample_concave_mirror',
  title: 'Concave Mirror & Ray Optics Explained',
  topic: 'Concave Mirror Image Formation Class 10 Physics',
  niche: 'study',
  visualStyle: 'whiteboard',
  aspectRatio: '16:9',
  language: 'hinglish',
  createdAt: new Date().toISOString(),
  viralHooks: [
    {
      angle: 'Real-Life Mystery',
      text: 'Dentist aapke daant dekhne ke liye aur gaadi ki headlight me hamesha Concave Mirror hi kyun lagta hai?',
    },
    {
      angle: 'Exam Shortcut',
      text: 'Class 10 Physics ke 6 ray diagrams ratne ki zaroorat nahi—bas ek rule samajh lo aur full marks pakke!',
    },
  ],
  thumbnail: {
    headlineText: '6 DIAGRAMS IN 1 TRICK',
    subText: 'Concave Mirror Physics',
    visualConcept: 'Clean whiteboard sketch of curved mirror with bright blue focus ray.',
    colorTip: 'Crisp off-white board with deep cobalt blue & red laser ray accent.',
  },
  policyGuide: {
    disclosureRecommended: false,
    recommendedCategory: 'Education',
    monetizationSafetyNotes: [
      'Pure educational STEM visual explanation — fully advertiser-friendly.',
      'Vector stroke hand-drawing keeps student attention locked through all 6 cases.',
    ],
  },
  scenes: [
    {
      id: 'study_s1',
      sceneNumber: 1,
      chapterTitle: 'Curved Mirror Mystery',
      durationSec: 6.5,
      narration:
        'सोचिए, जब आप एक चमकदार चम्मच के अंदर वाले हिस्से में देखते हैं तो आपका चेहरा उल्टा और बड़ा क्यों दिखता है?',
      deliveryCue: 'Friendly teacher tone, curious opening',
      onScreenKeywords: ['Converging Mirror', 'Inward Curve'],
      sourceCitation: 'Source: NCERT Class 10 Ch. 9',
      visualType: 'vector_sketch',
      visualData: {
        sketchTitle: 'Light Convergence on Concave Surface',
        conceptTag: 'RAY OPTICS FUNDAMENTAL',
        vectorPreset: 'prism_ray',
        bulletPoints: [
          'Reflecting surface curves inward like a cave',
          'Converges parallel sunlight to a sharp focal point',
          'Formula: f = R / 2 (Focal length = half radius)',
        ],
        imageQuery: 'Concave mirror optics diagram',
      },
    },
    {
      id: 'study_s2',
      sceneNumber: 2,
      chapterTitle: 'Focus vs Center',
      durationSec: 7.0,
      narration:
        'याद रखने का सबसे आसान नियम: जो भी प्रकाश किरण मुख्य अक्ष के समानांतर आती है, वह टकराने के बाद हमेशा फोकस बिंदु से गुजरती है।',
      deliveryCue: 'Clear, slow emphasis on Focus point',
      onScreenKeywords: ['Principal Axis', 'Focus (F)', 'Radius = 2F'],
      sourceCitation: 'Source: NCERT Formula f = R/2',
      visualType: 'highlighter_quote',
      visualData: {
        quote: 'Any light ray parallel to the Principal Axis passes directly through the Focus (F) after reflection.',
        highlightPhrase: 'passes directly through the Focus (F)',
        attribution: 'Golden Rule #1 of Ray Diagrams',
        bulletPoints: [
          'Ray through C reflects back along the exact same path',
          'Ray hitting Pole (P) obeys Angle i = Angle r',
        ],
      },
    },
    {
      id: 'study_s3',
      sceneNumber: 3,
      chapterTitle: 'Real vs Virtual Image',
      durationSec: 7.0,
      narration:
        'ज्यादातर स्थितियों में अवतल दर्पण वास्तविक और उल्टा प्रतिबिंब बनाता है, लेकिन जब वस्तु फोकस के अंदर आ जाए तो बड़ी और सीधी छवि बनती है।',
      deliveryCue: 'Contrast the two cases clearly',
      onScreenKeywords: ['Beyond F → Real', 'Inside F → Virtual'],
      sourceCitation: 'Source: NCERT Table 9.1',
      visualType: 'comparison',
      visualData: {
        leftTitle: 'Object Outside Focus (F)',
        leftPoints: [
          'Forms a Real & Inverted image',
          'Can be projected onto a lab screen',
          'Used in solar furnaces & projectors',
        ],
        rightTitle: 'Object Between P & F',
        rightPoints: [
          'Forms a Virtual & Erect magnified image',
          'Image appears behind the mirror',
          'Used by dentists & shaving mirrors',
        ],
      },
    },
  ],
};
