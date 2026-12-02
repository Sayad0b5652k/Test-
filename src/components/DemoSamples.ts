import { StoryboardProject } from '../types/studio';

export const SAMPLE_POLITICAL_PROJECT: StoryboardProject = {
  id: 'sample_delimitation_2026',
  title: 'Delimitation 2026: Kya Badal Jayega?',
  topic: 'Delimitation Commission 2026 India Political Explainer',
  niche: 'political',
  visualStyle: 'documentary',
  visualTheme: 'obsidian',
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
      'Pairs full-bleed editorial photography, authentic India state map, and step-by-step flowchart for high originality.',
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
        backdropMode: 'photo_backdrop',
        headline: 'Can One Formula Reshape Parliament?',
        subheadline: 'Understanding India’s post-2026 Delimitation freeze and what the Constitution says.',
        statNumber: '543 → 848',
        statLabel: 'Lok Sabha Seats Frozen Since 1976',
        bulletPoints: [
          'Every census triggers boundary & seat review under Article 82',
          '84th Amendment froze total seats until the first census after 2026',
          'North vs South representation balance is the core national debate',
        ],
        imageQuery: 'Parliament House New Delhi',
      },
    },
    {
      id: 'sample_s2',
      sceneNumber: 2,
      chapterTitle: 'North vs South Map',
      durationSec: 8.0,
      narration:
        'अगर सिर्फ नई जनसंख्या के आधार पर सीटें बांटी गईं, तो उत्तर प्रदेश और बिहार जैसे राज्यों की सीटें बढ़ेंगी जबकि तमिलनाडु और केरल जैसे राज्यों की हिस्सेदारी पर असर पड़ेगा।',
      deliveryCue: 'Analytical documentary tone while states light up on India map',
      onScreenKeywords: ['UP & Bihar Gain', 'South Concerns', 'Regional Share'],
      sourceCitation: 'Source: Census Projection Estimates',
      visualType: 'india_map',
      visualData: {
        mapTitle: 'Projected Seat Share Pressure Across India',
        mapFocusRegion: 'all',
        highlightedStates: [
          { state: 'Uttar Pradesh', value: '+Seats', color: 'amber' },
          { state: 'Bihar', value: '+Seats', color: 'amber' },
          { state: 'Rajasthan', value: '+Seats', color: 'amber' },
          { state: 'Tamil Nadu', value: 'Protected?', color: 'crimson' },
          { state: 'Kerala', value: 'Protected?', color: 'crimson' },
        ],
        mapPins: [
          { label: 'New Delhi (Parliament)', lon: 77.21, lat: 28.61 },
        ],
        bulletPoints: [
          'Northern states saw faster population growth since the 1971 freeze',
          'Southern states stabilized fertility early through health & education',
          'Debate centers on balancing citizen ratio with federal fairness',
        ],
      },
    },
    {
      id: 'sample_s3',
      sceneNumber: 3,
      chapterTitle: 'How Process Works',
      durationSec: 7.5,
      narration:
        'परिसीमन चार स्पष्ट चरणों में होता है: पहले जनगणना के आंकड़े आते हैं, फिर जनसंख्या अनुपात से सीटों का फॉर्मूला तय होता है, उसके बाद निर्वाचन क्षेत्रों की नई सीमा बनती है।',
      deliveryCue: 'Step-by-step instructional clarity',
      onScreenKeywords: ['Census Data', 'Boundary Redraw', 'Final Gazette'],
      sourceCitation: 'Source: Delimitation Act 2002',
      visualType: 'flowchart',
      visualData: {
        flowTitle: 'How India Redraws Parliamentary Constituencies',
        flowSteps: [
          {
            step: '1. Census Figures',
            detail: 'First census published post-2026 sets official population counts.',
            badge: 'Stage 1',
            tone: 'neutral',
          },
          {
            step: '2. Commission Setup',
            detail: 'Retired SC Judge + Election Commissioner lead seat allocation.',
            badge: 'Stage 2',
            tone: 'neutral',
          },
          {
            step: '3. Boundary Redraw',
            detail: 'District borders & SC/ST reserved constituencies adjusted cleanly.',
            badge: 'Stage 3',
            tone: 'accent',
          },
          {
            step: '4. Law Enacted',
            detail: 'Presidential gazette order becomes final and non-challengeable in court.',
            badge: 'Final',
            tone: 'alert',
          },
        ],
        bulletPoints: [
          'Previous commissions worked in 1952, 1963, 1973 and 2002',
        ],
      },
    },
    {
      id: 'sample_s4',
      sceneNumber: 4,
      chapterTitle: 'Seat Expansion Data',
      durationSec: 7.0,
      narration:
        'अगर दक्षिण की वर्तमान सीटें कम किए बिना अनुपात बराबर किया जाए, तो संसद के नए भवन में 848 से 888 सीटों तक विस्तार की क्षमता पहले ही बनाई गई है।',
      deliveryCue: 'Highlight exact numbers clearly',
      onScreenKeywords: ['543 Current', '888 Chamber Cap'],
      sourceCitation: 'Source: Lok Sabha Secretariat',
      visualType: 'bar_chart',
      visualData: {
        chartTitle: 'Lok Sabha Seat Scenarios',
        unit: '',
        bars: [
          { label: '1971 Freeze', value: 543, highlight: false },
          { label: 'Pro-Rata Expansion', value: 753, highlight: false },
          { label: 'New Chamber Cap', value: 888, highlight: true },
        ],
        bulletPoints: [
          'New Parliament building chamber can seat up to 888 MPs',
          'Expanding total seats avoids cutting existing southern seats outright',
        ],
      },
    },
    {
      id: 'sample_s5',
      sceneNumber: 5,
      chapterTitle: 'Two Sides of Debate',
      durationSec: 8.5,
      narration:
        'एक तरफ एक नागरिक एक वोट के बराबर मूल्य का सिद्धांत है, तो दूसरी तरफ कम आबादी वाले राज्यों की संघीय आवाज़ सुरक्षित रखने की चुनौती भी अहम है।',
      deliveryCue: 'Balanced, thoughtful comparison',
      onScreenKeywords: ['Vote Equality', 'Federal Safeguard'],
      sourceCitation: 'Source: Constitutional Policy Brief',
      visualType: 'comparison',
      visualData: {
        leftTitle: 'Population Principle',
        leftPoints: [
          'Ensures equal citizen-to-MP ratio across all Indian states',
          'Reflects 50+ years of demographic growth in UP, Bihar & MP',
          'Prevents large urban constituencies from becoming unmanageable',
          'Upholds constitutional ideal of one person, one vote weight',
        ],
        rightTitle: 'Federal Safeguard',
        rightPoints: [
          'Protects states rewarded early for literacy & healthcare gains',
          'Prevents steep drop in Southern states percentage share in House',
          'Preserves cooperative federalism and interstate trust',
          'Supports hybrid formulas combining GDP, health & population',
        ],
        comparisonVerdict: 'Way Forward: Expand total chamber strength with weighted federal protections.',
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
  visualTheme: 'obsidian',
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
      'Vector stroke hand-drawing + animated flowchart keeps student attention locked.',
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
        imageQuery: 'Optical lens refraction physics',
      },
    },
    {
      id: 'study_s2',
      sceneNumber: 2,
      chapterTitle: '3-Step Ray Rule',
      durationSec: 7.5,
      narration:
        'बोर्ड एग्जाम में कोई भी रे डायग्राम बनाने के तीन पक्के स्टेप याद रखो: पहले मुख्य अक्ष के समानांतर किरण भेजो, फिर फोकस से गुजारो, और जहां दोनों किरणें मिलें वहीं छवि बनती है।',
      deliveryCue: 'Clear, step-by-step classroom pacing',
      onScreenKeywords: ['Parallel Ray', 'Focus (F)', 'Intersection'],
      sourceCitation: 'Source: NCERT Rule Set',
      visualType: 'flowchart',
      visualData: {
        flowTitle: 'Universal Ray Diagram Method',
        flowSteps: [
          {
            step: '1. Send Parallel Ray',
            detail: 'Draw ray from object top parallel to Principal Axis.',
            badge: 'Ray 1',
            tone: 'neutral',
          },
          {
            step: '2. Pass Through Focus',
            detail: 'After reflection off concave curve, ray cuts Focus (F).',
            badge: 'Reflect',
            tone: 'accent',
          },
          {
            step: '3. Cross Second Ray',
            detail: 'Intersection of two reflected rays locates exact image.',
            badge: 'Image!',
            tone: 'alert',
          },
        ],
        bulletPoints: [
          'Ray passing through C reflects right back on itself',
        ],
      },
    },
    {
      id: 'study_s3',
      sceneNumber: 3,
      chapterTitle: 'Real vs Virtual Image',
      durationSec: 7.5,
      narration:
        'ज्यादातर स्थितियों में अवतल दर्पण वास्तविक और उल्टा प्रतिबिंब बनाता है, लेकिन जब वस्तु फोकस के अंदर आ जाए तो बड़ी और सीधी छवि बनती है।',
      deliveryCue: 'Contrast the two cases clearly',
      onScreenKeywords: ['Beyond F → Real', 'Inside F → Virtual'],
      sourceCitation: 'Source: NCERT Table 9.1',
      visualType: 'comparison',
      visualData: {
        leftTitle: 'Object Outside Focus (F)',
        leftPoints: [
          'Forms a Real & Inverted image in front of mirror',
          'Can be captured sharply onto a laboratory screen',
          'Magnification m stays negative across all cases',
          'Used in solar concentrators & cinema projectors',
        ],
        rightTitle: 'Object Between P & F',
        rightPoints: [
          'Forms a Virtual & Erect image behind the mirror',
          'Appears noticeably larger than actual object',
          'Magnification m becomes positive (+v / u)',
          'Used by dentists & precision shaving mirrors',
        ],
        comparisonVerdict: 'Exam Tip: Only between Pole (P) & Focus (F) gives Virtual + Erect image!',
      },
    },
  ],
};
