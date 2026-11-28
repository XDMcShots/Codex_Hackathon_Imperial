# ฐานข้อมูลตั้งต้นและแนวทางต้นแบบแอปโภชนาการ

สถานะ: ฉบับรวบรวมแหล่งข้อมูลและตัวอย่างเพื่อใช้วางต้นแบบ ยังไม่ใช่ฐานข้อมูลทางการแพทย์ที่ผ่านการตรวจรับรอง
วันที่รวบรวม: 28 พฤศจิกายน 2026

เอกสารนี้ขยายแนวคิดจาก `README.md`: ใช้ข้อมูลสุขภาพและผลเลือดช่วยวางแผนอาหาร พิจารณาสมุนไพรไทย ตรวจปฏิกิริยาระหว่างอาหาร สมุนไพร และยา แล้วช่วยจัดรายการซื้อของและเมนูที่ทำตามได้ง่าย

## แนวคิดผลิตภัณฑ์

แอปควรช่วยผู้ใช้ตอบคำถามง่าย ๆ ว่า **“สิ่งที่ฉันกินหรือกำลังจะกิน เข้ากับยาและข้อจำกัดสุขภาพของฉันหรือไม่ และถ้ามีข้อกังวลควรทำอะไรต่อ?”**

### หลักการออกแบบ

1. ใช้ภาษาคนทั่วไปก่อนศัพท์แพทย์: บอกผลที่อาจเกิดขึ้นและขั้นตอนถัดไป แล้วค่อยแสดงกลไกหรือรายละเอียดงานวิจัยเมื่อผู้ใช้กดดูเพิ่ม
2. แยกคำว่า **พบหลักฐาน**, **อาจมีปฏิกิริยา**, **ไม่พบข้อมูลในแหล่งที่ตรวจ**, และ **ข้อมูลยังไม่พอ** ออกจากกัน ห้ามแสดง “ปลอดภัยแน่นอน” เพียงเพราะค้นไม่พบ
3. อธิบายความต่างของอาหารตามปกติกับผลิตภัณฑ์เข้มข้น เช่น ขิงในอาหารไม่ควรถูกเหมารวมกับสารสกัดขิงขนาดสูง
4. แสดงแหล่งอ้างอิง วันที่ทบทวน และระดับหลักฐานให้ผู้ใช้ตรวจต่อได้
5. แจ้งให้ปรึกษาเภสัชกรหรือแพทย์เมื่อพบยาความเสี่ยงสูง หรือหลักฐานไม่ชัดเจน ห้ามแนะนำให้หยุดหรือปรับยาที่แพทย์สั่ง
6. ให้ผู้ใช้เลือกเปิดเผยข้อมูลเท่าที่จำเป็น โดยเฉพาะยา ผลเลือด และข้อมูลลำไส้

## ขอบเขตต้นแบบที่แนะนำ

### MVP: ตรวจรายการอาหาร สมุนไพร และยา

1. ผู้ใช้เพิ่มยาที่ใช้ โดยค้นจากชื่อสามัญหรือชื่อการค้า และยืนยันตัวยาสำคัญ
2. ผู้ใช้เพิ่มอาหารหรือสมุนไพร โดยระบุรูปแบบให้ชัด: อาหาร/เครื่องดื่ม, สมุนไพรสดหรือแห้ง, ชาชง, ผง, สารสกัด หรือผลิตภัณฑ์เสริมอาหาร
3. แอปตรวจคู่รายการกับฐานข้อมูลที่มีแหล่งอ้างอิง แล้วสรุปเป็นการ์ดสั้น ๆ:
   - **มีปฏิกิริยาที่มีหลักฐานในคน** — อธิบายผลและสิ่งที่ควรทำ
   - **มีสัญญาณที่ควรระวัง** — ระบุว่าหลักฐานมาจากสัตว์/หลอดทดลอง/กลไกที่คาดไว้
   - **ไม่พบข้อมูลในแหล่งที่ตรวจ** — บอกชื่อแหล่งและวันที่ค้น ไม่รับรองว่าปลอดภัย
   - **ข้อมูลไม่พอระบุชนิดหรือปริมาณ** — ถามรายละเอียดเพิ่มแทนการเดา
4. ให้ดูรายละเอียดการศึกษาและคำอธิบายศัพท์ได้โดยสมัครใจ
5. เสนอให้ถามเภสัชกร/แพทย์เมื่อเป็นยาที่มีช่วงระดับการรักษาแคบ หรือเมื่อผลกระทบอาจรุนแรง

### ต่อขยายหลัง MVP

- **แผนอาหารและสูตรอาหาร:** ใช้ข้อจำกัดอาหาร ความชอบ งบประมาณ และข้อมูลโภชนาการอาหารไทยช่วยจัดเมนูและรายการซื้อของ
- **ผลเลือด:** ให้ผู้ใช้กรอกค่าพร้อมหน่วยและช่วงอ้างอิงจากใบผลตรวจของตนเอง แอปช่วยจัดข้อมูลและให้ความรู้ ไม่วินิจฉัยภาวะขาดสารอาหารหรือโรคจากค่าเดียว ช่วงอ้างอิงอาจต่างกันตามห้องปฏิบัติการและวิธีตรวจ [MedlinePlus: How to Understand Your Lab Results](https://medlineplus.gov/lab-tests/how-to-understand-your-lab-results/)
- **Gut profile:** ระยะแรกให้เป็นหน้าความรู้หรือโหมดวิจัยที่สมัครใจเท่านั้น ยังไม่ควรใช้ผลจุลชีพจากงานวิจัยประชากรทั่วไปเพื่อทำนายอาหารเฉพาะบุคคลหรือวินิจฉัยโรค
- **Gut model:** ใช้เป็นงานทดลองเชิงวิจัยแยกจากคำแนะนำผู้ใช้ เพราะแบบจำลองเมแทบอลิซึมของจุลชีพเป็นการคาดการณ์กลไก ไม่ใช่หลักฐานว่าผลนั้นเกิดกับคนจริง
- **คำว่า “สูตรเสริมฤทธิ์”:** ใช้ได้ในความหมายด้านรสชาติหรือการทำอาหาร แต่ไม่ควรอ้างว่าอาหาร/สมุนไพรหลายชนิดเสริมผลรักษากัน หากไม่มีหลักฐานทางคลินิกที่ตรงกับส่วนผสมและปริมาณนั้น

### มิติแพทย์แผนไทย ฤดูกาล และภูมิภาค

- ในแนวคิดแพทย์แผนไทยมีธาตุ 4 คือ ดิน น้ำ ลม ไฟ และพิจารณาปัจจัยอื่นร่วมด้วย เช่น อายุ ฤดูกาล เวลา และถิ่นที่อยู่อาศัย [ศูนย์การแพทย์กาญจนาภิเษก มหิดล](https://www.gj.mahidol.ac.th/main/tard/)
- การจับคู่รสอาหารกับธาตุเจ้าเรือนควรบันทึกว่าเป็น **คำแนะนำตามกรอบแพทย์แผนไทย** ไม่ใช่คำแนะนำทางการแพทย์สากลหรือข้อกำหนดให้ทุกคนกินเหมือนกัน งานทดลองหนึ่งศึกษาผู้มีภาวะไขมันในเลือดผิดปกติ 192 คน โดยให้คำแนะนำโภชนบำบัดแบบ TLC ร่วมกับอาหารตามธาตุเป็นเวลา 12 สัปดาห์ ผลที่รายงานจึงไม่ควรถูกตีความว่าอาหารตามธาตุเพียงอย่างเดียวรักษาโรคได้ [Singhato et al., 2024](https://nopr.niscpr.res.in/bitstream/123456789/65088/1/IJTK%20Vol.23%2812%29%201135-1143.pdf)
- งานอธิบายหลักฤดูกาลของมหิดลแบ่งเป็นฤดูร้อน ฝน และหนาวตามเดือนจันทรคติ จึงไม่ควรแปลงเป็นเดือนปฏิทินแบบตายตัวโดยไม่เก็บเกณฑ์ต้นทาง [Mahidol: Thai Traditional Medicine Theory in Relation to Seasons](https://pharmacy.mahidol.ac.th/en/knowledge/article/65/th/index.php)
- ตัวอย่างที่มีแหล่งข้อมูลจากกรมการแพทย์แผนไทยฯ ผ่านเว็บไซต์รัฐบาล: หน้าร้อนมีตัวอย่างแกงเลียง แกงจืดฟัก แกงจืดตำลึง และแกงขี้เหล็ก; หน้าฝนยกตัวอย่างอาหารรสร้อน เช่น ไก่ผัดขิง แกงข่าไก่ และแกงส้ม; ช่วงเปลี่ยนจากฝนสู่หนาวมีตัวอย่างแกงส้มดอกแค มะขาม และผัก [หน้าร้อน](https://www.thailand.go.th/public/guide-book-detail/001_07_038), [หน้าฝน](https://www.thailand.go.th/visit-thailand-detail/001_07_037), [หน้าหนาว](https://thailand.go.th/issue-focus-detail/001_07_039?hl=en)
- แหล่งอาหารท้องถิ่นที่ตรวจพบยังไม่ผูกกับฤดูเก็บเกี่ยวหรือธาตุเจ้าเรือนอย่างเป็นระบบ หน้าเมนูอาหารไทยของสถาบันโภชนาการ มหิดลแยกเมนูตามภาค (และแยกภาคตะวันออกด้วย) แต่เป็นรายการตัวอย่างอาหาร ไม่ใช่ฐานข้อมูลฤดูกาลหรือข้อแนะนำสุขภาพ [ภาคเหนือ](https://inmu.mahidol.ac.th/gallery/inmucooking/North_food.html), [ภาคกลาง](https://inmu.mahidol.ac.th/gallery/inmucooking/Central_Region_food.html), [ภาคอีสาน](https://inmu.mahidol.ac.th/gallery/inmucooking/northeast_food.html), [ภาคใต้](https://inmu.mahidol.ac.th/gallery/inmucooking/South_food.html), [ภาคตะวันออก](https://inmu.mahidol.ac.th/gallery/inmucooking/Eastern_food.html)
- กรมส่งเสริมวัฒนธรรมมีชุดข้อมูลอาหารไทยพื้นถิ่น 52 ระเบียน ระบุขอบเขตเชิงพื้นที่ระดับจังหวัด และเผยแพร่เป็น CSV แต่เงื่อนไขที่ระบุจำกัดการทำซ้ำ/เผยแพร่ไว้เพื่อวัตถุประสงค์ทางการศึกษา และเป็นสัญญาอนุญาตไม่ใช้เพื่อการค้า จึงใช้เป็นแหล่งอ้างอิงและทดลองในงานศึกษาได้ แต่ต้องขออนุญาตก่อนนำข้อมูลไปใช้ในผลิตภัณฑ์เชิงพาณิชย์ [ข้อมูลและเงื่อนไขการใช้](https://data.go.th/th/dataset/fod_51_01)
- สำหรับต้นแบบ ให้แสดงคำแนะนำตามบริบทที่ผู้ใช้เลือก (ธาตุเจ้าเรือน/ฤดูกาล/ภูมิภาค) และอธิบายว่าข้อมูลส่วนไหนมาจากคัมภีร์/องค์ความรู้แผนไทย ส่วนไหนมาจากงานโภชนาการหรือการทดลอง ห้ามสรุปแทนผู้ใช้ว่า “ธาตุเสีย” จากอาการหรือแบบสอบถามสั้น ๆ

## แหล่งข้อมูลที่ควรเริ่มตรวจสอบ

| แหล่งข้อมูล | มีอะไร | นำไปใช้อย่างไร | ข้อจำกัด/สิ่งที่ต้องตรวจเพิ่ม |
|---|---|---|---|
| [PHARM Database และฐานข้อมูลสมุนไพร ศูนย์ข้อมูลสมุนไพร มหิดล](https://medplant.mahidol.ac.th/mpic/services.asp) | PHARM รวบรวมรายงานวิจัยและสรรพคุณตามตำรายาไทยของพืชสมุนไพร 1,167 ชนิด; หน้าเดียวกันระบุฐานข้อมูลทางคลินิก ฐานข้อมูลพิษวิทยา และฐานข้อมูลปฏิกิริยาสมุนไพรกับยาแผนปัจจุบัน | ชื่อพืชไทย/อังกฤษ/วิทยาศาสตร์ การใช้ตามตำรา หลักฐานคลินิก ความปลอดภัย และใช้เป็นจุดเริ่มค้นปฏิกิริยา | หน้าเว็บยืนยันว่ามีบริการค้น แต่ไม่ได้ระบุ API, รูปแบบส่งออก, สิทธิ์นำข้อมูลไปใช้ในแอป หรือการใช้งานเชิงพาณิชย์ ต้องขอข้อมูล/เงื่อนไขจากมหิดลก่อนคัดลอกข้อมูลเข้าแอป |
| [คลังความรู้กรมการแพทย์แผนไทยและการแพทย์ทางเลือก (DTAM)](https://ttdkl.dtam.moph.go.th/) และ [ฐานข้อมูลงานวิจัย DTAM](https://rdtam.dtam.moph.go.th/th) | ข้อมูลสมุนไพร กฎหมาย ตำรา และงานวิจัยด้านแพทย์แผนไทย | แหล่งบริบทไทยและแหล่งค้นเอกสารปฐมภูมิ | ต้องตรวจสิทธิ์นำแต่ละเอกสารไปทำซ้ำ รวมทั้งแยกคำกล่าวอ้างดั้งเดิมออกจากผลทดลองทางคลินิก |
| [โครงการรวบรวมข้อมูลปฏิกิริยาสมุนไพรกับยาแผนปัจจุบันของ DTAM](https://rdtam.dtam.moph.go.th/data_collections/3210) | ระบุการรวบรวมหลักฐานในคน สัตว์ และหลอดทดลอง พร้อมวางหัวข้อผล กลไก ความน่าเชื่อถือ ความเสี่ยง ความรุนแรง และคำแนะนำ; กล่าวถึงสมุนไพรไทย เช่น ขมิ้นชัน ขิง กระเทียม มะระขี้นก ฟ้าทะลายโจร และชะเอมเทศ | ใช้เป็นรายการสมุนไพรลำดับต้น ๆ สำหรับค้นและทำชุดทดสอบ | หน้าโครงการอธิบายเป้าหมายการจัดทำ/เผยแพร่ฐานข้อมูล แต่ไม่ได้ยืนยันว่าเปิด API หรือดาวน์โหลดข้อมูลครบแล้ว ควรติดต่อ DTAM ตรวจสถานะปัจจุบันก่อน |
| [Thai Food Composition Database v3, มหิดล](https://inmu.mahidol.ac.th/thaifcd/) | ข้อมูลสารอาหารของอาหารไทยจากผลวิเคราะห์และตารางอาหารไทย รุ่นออนไลน์ v3 สิงหาคม 2025 | คำนวณสารอาหารในเมนูไทยและแสดงปริมาณต่อหน่วยบริโภค | เว็บระบุการใช้ไม่เชิงพาณิชย์ได้โดยไม่เสียค่าใช้จ่ายและต้องอ้างอิง ส่วนการนำไปใช้ในสินค้า/บริการเชิงพาณิชย์หรือทำซ้ำ/แจกจ่ายอาจมีค่าธรรมเนียมและต้องขออนุญาต |
| [USDA FoodData Central API](https://fdc.nal.usda.gov/api-guide/) | ค้นและดึงข้อมูลสารอาหารอาหารทั่วไป/อาหารแบรนด์ผ่าน API | ใช้เสริมกรณีไม่มีข้อมูลในฐานข้อมูลอาหารไทย | API ต้องใช้ API key; ความครอบคลุมอาหารท้องถิ่นและชื่ออาหารไทยอาจไม่เพียงพอ |
| [รายการเมนูไทยแยกตามภูมิภาค สถาบันโภชนาการ มหิดล](https://inmu.mahidol.ac.th/gallery/inmucooking/) | ตัวอย่างเมนูภาคเหนือ กลาง อีสาน ใต้ และตะวันออก | เติมชื่อเมนูและภูมิภาคให้ค้นง่าย | หน้าเว็บไม่ได้ให้ข้อมูลฤดูกาล สรรพคุณธาตุ หรือค่าทางโภชนาการครบทุกเมนู; ตรวจลิขสิทธิ์ก่อนคัดลอกสูตร/ภาพ |
| [อาหารไทยพื้นถิ่น กรมส่งเสริมวัฒนธรรม](https://data.go.th/th/dataset/fod_51_01) | CSV 52 ระเบียน มีชื่ออาหาร วัตถุดิบ/ส่วนประกอบ และขอบเขตข้อมูลระดับจังหวัด | เป็นจุดเริ่มสำหรับเชื่อมเมนู วัตถุดิบ และพื้นที่ | เงื่อนไขระบุใช้เพื่อการศึกษา/ไม่ใช้เพื่อการค้าและจำกัดการทำซ้ำหรือเผยแพร่; ขออนุญาตก่อนใช้กับผลิตภัณฑ์ |
| [แพทย์แผนไทยกับฤดูกาลและธาตุ](https://pharmacy.mahidol.ac.th/en/knowledge/article/65/th/index.php), [ข้อมูลอาหารตามฤดูกาลของ DTAM/รัฐบาล](https://www.thailand.go.th/public/guide-book-detail/001_07_038) | กรอบฤดูร้อน/ฝน/หนาวและตัวอย่างอาหาร/สมุนไพรในแต่ละฤดู | แสดงบริบทวัฒนธรรมและคำแนะนำตามฤดูกาลแยกจากผลทางโภชนาการ/เภสัชวิทยา | นิยามฤดูกาลอิงคติ/ปฏิทินจันทรคติได้ ไม่เท่ากับฤดูกาลเกษตรของทุกจังหวัด; หน้ารัฐบาลเป็นความรู้ประชาชน ไม่ใช่ฐานข้อมูลผลทดลองอาหาร |
| [GMrepo](https://gmrepo.humangut.info/home) | ฐานข้อมูล metagenome ลำไส้มนุษย์ พร้อมข้อมูลตัวอย่างและการจัดกลุ่มฟีโนไทป์/โรค | ค้นภาพรวมงานวิจัย gut microbiome และระบุชุดข้อมูลที่เกี่ยวข้อง | เป็นข้อมูลวิจัยหลายโครงการ ซึ่งวิธีเก็บตัวอย่าง ประชากร และวิธีวิเคราะห์อาจต่างกัน ตรวจคำอธิบายและเงื่อนไขของแต่ละชุดก่อนนำมารวม |
| [curatedMetagenomicData](https://bioconductor.org/packages/release/data/experiment/html/curatedMetagenomicData.html) | ข้อมูลไมโครไบโอมมนุษย์ที่ผ่านการจัดรูปแบบ มี taxonomic abundance, gene families และ pathway profiles พร้อม metadata | วิเคราะห์โปรไฟล์และหน้าที่ที่อาจเกี่ยวกับอาหาร/สุขภาพในงานวิจัย | เป็นเครื่องมือ/ชุดข้อมูลสำหรับการวิเคราะห์ ไม่ใช่เกณฑ์วินิจฉัยรายบุคคล; ต้องอ่านใบอนุญาตของแต่ละข้อมูลและแพ็กเกจ |
| [AGORA2: Digital Metabolic Twin](https://www.digitalmetabolictwin.org/reconstructions) และ [บทความ AGORA2](https://www.nature.com/articles/s41587-022-01628-0) | แบบจำลองเมแทบอลิซึมระดับจีโนมของจุลชีพมนุษย์ 7,302 สายพันธุ์; บทความรายงานความสามารถด้านการเปลี่ยนแปลงยาในจุลชีพบางชนิด | เป็นแหล่งสำหรับทดลองจำลองปฏิสัมพันธ์ของอาหาร/สาร/ยาและจุลชีพในอนาคต | ผลจากแบบจำลองเป็นสมมติฐาน/ศักยภาพทางเมแทบอลิซึม ต้องตรวจเทียบกับข้อมูลทดลองและคนจริงก่อนสื่อสารเป็นคำแนะนำสุขภาพ |
| [NCCIH: Herb–Drug Interactions](https://www.nccih.nih.gov/health/providers/digest/herb-drug-interactions) และ [WHO technical guidance](https://www.who.int/publications/i/item/9789240019140) | สรุปตัวอย่างและข้อจำกัดของหลักฐานปฏิกิริยาสมุนไพรกับยา; WHO ครอบคลุมกลไก การประเมิน และการติดตาม | วางกรอบคุณภาพหลักฐานและรูปแบบคำเตือนที่ไม่กล่าวเกินข้อมูล | NCCIH ระบุว่าหลายข้อกังวลมาจากสัตว์/หลอดทดลอง และการศึกษาในคนยังจำกัดหรือให้ผลไม่ชัดเจน |

## ตัวอย่างปฏิกิริยาที่ใช้เป็น seed data สำหรับทดสอบต้นแบบ

ข้อมูลต่อไปนี้เป็นตัวอย่างที่มีแหล่งอ้างอิง ไม่ใช่คำแนะนำรายบุคคล และควรมีผู้เชี่ยวชาญตรวจซ้ำก่อนนำเข้า production

| คู่รายการ | สิ่งที่ทราบจากแหล่งอ้างอิง | วิธีแสดงผลที่เหมาะกับผู้ใช้ |
|---|---|---|
| เกรปฟรุต/น้ำเกรปฟรุต + ยาบางชนิด | FDA ยกตัวอย่างยาบางตัวในกลุ่ม statin, ยาความดันบางชนิด, cyclosporine และยาชนิดอื่น ๆ; กลไกอาจเพิ่มระดับยาผ่าน CYP3A4 ในลำไส้ หรือทำให้ยาบางตัวดูดซึมน้อยลงผ่านตัวขนส่งยา ไม่ได้กระทบทุกตัวในกลุ่มเดียวกัน [FDA](https://www.fda.gov/consumers/consumer-updates/grapefruit-juice-and-some-drugs-dont-mix) | ถามชื่อสารสำคัญของยาและรูปแบบ/ปริมาณเกรปฟรุต ห้ามเตือนเหมารวมเพียงชื่อกลุ่มยา |
| St. John’s wort + ยาบางชนิด | NCCIH ระบุว่ามีปฏิกิริยาที่มีนัยสำคัญทางคลินิกกับยาบางตัว เช่น cyclosporine, ยาคุมกำเนิด, warfarin และ digoxin โดยสมุนไพรนี้กระตุ้น CYP450 และ P-glycoprotein [NCCIH](https://www.nccih.nih.gov/health/providers/digest/herb-drug-interactions) | จัดเป็นตัวอย่างสำหรับเส้นทางคำเตือนระดับสูง พร้อมขอให้ปรึกษาเภสัชกร/แพทย์ ไม่เสนอให้หยุดยาเอง |
| Ginkgo biloba + warfarin | NCCIH รายงานความสัมพันธ์กับความเสี่ยงเลือดออกรุนแรงที่เพิ่มขึ้นเมื่อเทียบกับ warfarin อย่างเดียว [NCCIH](https://www.nccih.nih.gov/health/providers/digest/herb-drug-interactions) | แสดงเป็นข้อกังวลที่ต้องปรึกษาผู้เชี่ยวชาญ และขอข้อมูลรูปแบบผลิตภัณฑ์แปะก๊วย |
| อาหารที่มีวิตามิน K + warfarin | ฉลากยาใน DailyMed ระบุว่าปริมาณวิตามิน K จากอาหารอาจมีผลต่อการรักษา และแนะนำให้รับประทานอาหารสมดุลโดยคงปริมาณวิตามิน K ให้สม่ำเสมอ [DailyMed: warfarin](https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=ab98f729-31b4-2b6d-e053-2995a90afed7) | สื่อสารเรื่องความสม่ำเสมอของอาหารและการปรึกษาผู้รักษา ไม่ใช้ข้อความให้หลีกเลี่ยงผักทั้งหมด |
| อาหารหรือสมุนไพรสองชนิดร่วมกัน | ยังไม่ควรสร้างคำเตือนจากการรวมรายการโดยอัตโนมัติ หากไม่มีข้อมูลเฉพาะของคู่นั้น การพบกลไกแยกกันไม่ได้พิสูจน์ว่าคู่นั้นมีผลเสียหรือเสริมฤทธิ์กันในคน | ค้นหลักฐานเป็นรายคู่ หากไม่มีให้แสดง “ข้อมูลไม่เพียงพอ” พร้อมบอกว่าตรวจจากแหล่งใดและวันไหน |

## Diabetes prototype: competitor scan and differentiation hypothesis

**Desk-research snapshot: 28 November 2026.** This is an initial scan of publicly described products and research, not a complete competitor audit. Features may change; verify them with users and direct product testing before making market claims.

| Existing product or evidence | Publicly described capabilities | Product implication |
|---|---|---|
| [Rama Diabetes Care app study, JMIR Diabetes (2025)](https://diabetes.jmir.org/2025/1/e83685) | A Thai type 2 diabetes self-management app with a dietitian-verified Thai/international food database and six domains: food logging, glucose, medication, activity, weight, and symptom screening. | “Thai food database + diabetes tracking” is already represented; it is not enough as the product's sole differentiator. |
| [FoodChoice, NECTEC](https://www.nectec.or.th/innovation/innovation-mobile-application/foodchoice.html) | Scans packaged-food barcodes and presents label nutrition in a simpler form for health-related product choices. | Packaged-food label interpretation is an existing local capability; the prototype can focus on prepared meals and practical adaptations. |
| [DMThai Diary](https://play.google.com/store/apps/details?hl=en_US&id=th.or.nectec.hlm.diabetesone) | Supports type 1 diabetes logging, carbohydrate calculation, insulin-dose calculation, and glucose alerts. | Avoid duplicating insulin and glucose-management functions; medication or insulin calculations are out of scope for this food-first prototype. |
| [Doctor Anywhere Thailand nutrition service](https://www.doctoranywhere.co.th/nutrition) | Offers access to nutrition experts and personalised plans for chronic conditions including diabetes. | A professional-facing workflow alone is not a differentiator; test whether a lightweight patient-facing meal decision can complement professional care. |
| [KinD Thai nutrition app listing](https://apps.apple.com/th/app/kind-%E0%B8%81-%E0%B8%99%E0%B8%94/id6784714284) | Describes Thai meal planning, dish substitutions, budget-aware plans, logging, and health/allergy filters. | Generic Thai meal planning and substitutions are also present. Diabetes-specific constraints, transparent evidence, and shared review need to be tested as a combined workflow. |
| [Kairi: Blood Pressure & Sugar app listing](https://apps.apple.com/th/app/kairi-blood-pressure-sugar/id6817054094) | Describes meal/menu/barcode scanning, carbohydrate counting, health-number tracking, recipes, and meal planning for blood sugar and other goals. | Diabetes-focused scanning, carb counting, and meal planning are already claimed by a Thai-market app; test whether evidence-transparent adaptations and professional review solve a distinct unmet need. |
| [Thai Diabetes Association clinical practice guideline (2023; revised February 2024)](https://dmthai.org/new/index.php/activities-and-news/news-pr/naewthang-wech-ptibati-sahrab-rokh-bea-hwan-2566-chbab-prabprung-kph-67) | Current local clinical guidance is the source to prioritise when defining diabetes safety and referral boundaries. | Have a diabetes clinician and dietitian translate reviewed guidance into any prototype rules; do not derive clinical thresholds from app competitor features. |

### What Thai research says about dietary follow-through

The team's observation that some people find it hard to follow food advice has support in Thai studies, but it should not be framed as a national character trait or as patients simply refusing advice:

- A qualitative study interviewed 24 Thai adults with type 2 diabetes and found misunderstandings about carbohydrates, difficulty estimating portions, and external pressures on eating. Work constraints and the influence of family and friends mattered; the authors specifically noted that portion-estimation methods should fit Thai eating styles ([Prutanopajai et al., 2018](https://he01.tci-thaijo.org/index.php/JNAT/article/view/160026)).
- A cross-sectional study of 304 Thai adults with type 2 diabetes at two Bangkok hospitals found high free-sugar intake and low fibre intake relative to recommendations. In a 213-person subset, nutrition knowledge was not associated with reported dietary self-care behaviour. This supports testing practical support, while the two-hospital sample and self-reported measures limit generalisation ([Thewjitcharoen et al., 2018](https://pmc.ncbi.nlm.nih.gov/articles/PMC6317123/)).
- A small qualitative study of 27 Thai Buddhist and Muslim adults with type 2 diabetes after an empowerment programme described diet as the hardest self-care area and identified economic difficulty, incorrect knowledge, and misleading beliefs as barriers ([Lundberg & Thrakul, 2018](https://onlinelibrary.wiley.com/doi/10.1111/nhs.12423)).

Taken together, these studies suggest a **knowledge-to-daily-life gap**, not merely a lack of meal plans. They are older and specific to their samples; validate present-day barriers with the intended users and care teams.

### Differentiation hypothesis to test

Position the first prototype as a **real-life follow-through companion** for people with diabetes. A person brings a care-team-agreed food goal into an actual Thai eating situation (home, street-food stall, workplace canteen), gets a few feasible adaptations to familiar food, and can record what made the goal hard (cost, work schedule, portion uncertainty, family/social meals, taste, or food availability). With the person's consent, the care team can review the barrier summary and adapt the plan together. Keep this non-judgmental and avoid adherence scores, streaks, or shame-based reminders. The combination may be a useful product angle, but this desk scan does not establish that it is unique; test it with people with diabetes and healthcare professionals before making a market claim.

One useful prototype experiment is to compare two clickable flows: **(A)** generic weekly meal plan; **(B)** “what are you about to eat?” with practical substitutions and a “what made this difficult?” option that creates a patient-controlled clinician discussion summary. Ask participants which better fits a normal week, what feels intrusive or blaming, and whether the suggested adaptations are realistic and affordable.

## Regional edible plants and culinary herbs

Regional vegetables and culinary herbs can make the meal adaptations more familiar and locally practical. Treat them as **foods first** and maintain a clear boundary from medicinal-herb advice.

| Source | What it contributes | Use and limitation |
|---|---|---|
| [Thai Local Vegetables Database, JIRCAS](https://www.jircas.go.jp/en/database/thaivege) | A searchable reference on Thai local edible plants, with taxonomy and information on local use; developed with Kasetsart University's Institute of Food Research and Product Development and other partners. | Useful for discovering names, identities, and local-use context. It is not by itself proof of a diabetes benefit, comprehensive nutrient composition, or current market availability. Check reuse terms and cite the database. |
| [Online Thai Food Composition Database v3, INMU Mahidol](https://inmu.mahidol.ac.th/thaifcd/) | Reviewed nutrient composition data, version 3 (August 2025), developed using FAO/INFOODS processes. | Use for nutrient values only where the food and preparation match. The site allows free non-commercial use with acknowledgement; commercial reuse requires permission. |
| [Nutrient and mineral composition of wild leafy vegetables of Karen and Lawa communities](https://pubmed.ncbi.nlm.nih.gov/33256047/) | Analysis of selected wild leafy vegetables consumed in Northern Thailand. | Demonstrates that composition can be measured for specific plants and communities; the study itself recommends further food-safety analysis for compounds such as heavy metals and anti-nutrients. Do not generalise its findings to all local plants. |
| [DTAM Knowledge Repository](https://ttdkl.dtam.moph.go.th/) | Government traditional-medicine knowledge portal and links to Thai medicinal plant research resources. | Use as a discovery/reference source for medicinal plant identity and traditional-use claims; verify the underlying source, evidence type, safety, and product/preparation before making an interaction statement. |

### Plant data and safety rules

- Keep separate records for **edible vegetable**, **culinary herb/spice**, **traditional medicinal plant**, and **supplement/extract**. One species may appear in more than one category, but the consumed part and preparation must be explicit.
- Capture Thai/common/local names and aliases, accepted scientific name, edible or used plant part, preparation/form, region/community, season only when sourced, serving basis, nutrient source, evidence type, safety notes, and source/license.
- Match nutrient data to edible portion and preparation. If the composition of the identified local variety is unknown, leave the value unknown instead of copying a value from a different species or preparation.
- Keep evidence levels visible: food-composition analysis; human clinical evidence; observational evidence; animal/in-vitro results; traditional use. Laboratory findings about glucose-related enzymes are not proof that eating the plant treats diabetes.
- Review allergies, toxicity, contamination, dose, and medicine interactions separately. A herb used as a normal culinary ingredient is not automatically equivalent to a medicinal dose or concentrated extract.
- For the prototype, include only a small, source-traceable set of familiar edible plants. Do not label any plant “anti-diabetic” or recommend medicinal herbs to control glucose without a separate clinical evidence review.

### Prototype boundary

- Use synthetic profiles and sample foods only. Do not present the current regional or traditional-medicine examples as validated diabetes meal plans.
- Add diabetes-specific nutrition values and rules only from reviewed, traceable sources; include serving assumptions and data limitations for every dish.
- Do not calculate insulin doses, predict glucose, recommend medication changes, or promise glycaemic outcomes.
- Before implementing safety logic, select the first diabetes cohort (type, age range, treatment/medication context, and any exclusions) with clinical reviewers.

**ข้อสำคัญ:** “ไม่มีรายงานที่พบ” ไม่เท่ากับ “พิสูจน์แล้วว่าไม่มีปฏิกิริยา” โดยเฉพาะสมุนไพรที่ส่วนพืช วิธีสกัด ความเข้มข้น และคุณภาพผลิตภัณฑ์ต่างกันมาก [NCCIH](https://www.nccih.nih.gov/health/providers/digest/herb-drug-interactions), [WHO](https://www.who.int/publications/i/item/9789240019140)

## รูปแบบข้อมูลที่แนะนำ

### รายการอาหาร/สมุนไพร/ยา

| ฟิลด์ | ตัวอย่าง/เหตุผล |
|---|---|
| `entity_id` | รหัสคงที่ที่แอปใช้เชื่อมข้อมูล |
| `entity_type` | `food`, `herb`, `medicine`, `nutrient`, `microbe` |
| `display_name_th`, `display_name_en` | ชื่อที่แสดงและชื่อค้นหา |
| `scientific_name`, `synonyms` | สำคัญต่อสมุนไพรเพื่อไม่ให้ชื่อสามัญที่ซ้ำกันปะปน |
| `active_ingredient` | ตัวยาสำคัญของยา หรือสารสำคัญที่ระบุในผลิตภัณฑ์ |
| `plant_part`, `preparation`, `extract_ratio`, `dose`, `route` | แยกใบ/ราก/เมล็ด อาหาร/ชง/ผง/สารสกัด และปริมาณ |
| `food_form`, `serving_size` | แยกอาหารปกติและปริมาณที่รับประทาน |
| `region_code`, `province_code`, `local_name` | แหล่งที่มาหรือชื่ออาหารท้องถิ่น; เว้นว่างถ้าแหล่งข้อมูลบอกได้เพียงระดับภาค |
| `season_code`, `season_basis`, `harvest_months` | ฤดูกาลตามคำแนะนำแผนไทยต้องแยกจากฤดูเก็บเกี่ยวจริง; ใช้ `null` จนกว่าจะมีหลักฐานพื้นที่รองรับ |
| `constitution_tags`, `taste_tags`, `tradition_source_id` | เก็บความสัมพันธ์ตามแนวคิดธาตุ/รส พร้อมแหล่งที่มาและชนิดหลักฐาน ห้ามแปลงเป็นข้อห้ามทางการแพทย์ |
| `source_id`, `license`, `last_reviewed` | ติดตามที่มา สิทธิ์ และความใหม่ของข้อมูล |

### ระเบียนปฏิกิริยา (interaction record)

| ฟิลด์ | ความหมาย |
|---|---|
| `pair_type` | `food-drug`, `herb-drug`, `herb-herb`, `food-herb`, `food-food` |
| `entity_a_id`, `entity_b_id` | คู่สิ่งที่ตรวจพบปฏิกิริยา |
| `effect` | เช่น เพิ่ม/ลดระดับยา เพิ่มผลข้างเคียง เสริมฤทธิ์ลดน้ำตาล หรือไม่พบผลที่มีนัยสำคัญ |
| `mechanism` | PK (การดูดซึม/เมแทบอลิซึม/ขับออก) หรือ PD (ฤทธิ์ทางเภสัชวิทยา) พร้อมความไม่แน่นอน |
| `evidence_type` | การศึกษาในคน, observational/case report, สัตว์, in vitro, แบบจำลอง หรือการใช้ตามตำรา |
| `evidence_strength`, `severity`, `likelihood` | เก็บเป็นคนละแกน ไม่รวมเป็นคะแนนเดียวที่ซ่อนที่มา |
| `dose_and_form_context` | ปริมาณ รูปแบบผลิตภัณฑ์ ระยะเวลา และประชากรที่ศึกษา |
| `consumer_summary`, `recommended_next_step` | ข้อความอ่านง่ายและการกระทำที่ปลอดภัย |
| `citations`, `reviewer`, `review_date`, `jurisdiction` | แหล่งอ้างอิง ผู้ทบทวน วันที่ และบริบทประเทศ |

ระดับหลักฐานเบื้องต้นที่ควรแสดงอย่างตรงไปตรงมา:

1. **หลักฐานในคนที่เกี่ยวข้องโดยตรง** — clinical trial, pharmacokinetic study หรือผลลัพธ์ทางคลินิก
2. **รายงานในคน/ข้อมูลสังเกตการณ์** — case report, cohort หรือฐานรายงานเหตุการณ์ไม่พึงประสงค์
3. **หลักฐานก่อนคลินิก** — สัตว์หรือหลอดทดลอง
4. **คาดการณ์จากกลไก/แบบจำลอง** — CYP/P-gp หรือ gut model โดยยังไม่ยืนยันผลจริงในคน
5. **การใช้ตามตำรา/ภูมิปัญญา** — แสดงเป็นบริบทการใช้ดั้งเดิม ไม่ปะปนกับการพิสูจน์ประสิทธิผลทางคลินิก

## UX: ทำให้เข้าใจง่าย

- หน้าแรกมีช่องเดียวว่า **“อยากตรวจอะไร?”** แล้วให้เพิ่มยา อาหาร หรือสมุนไพรเป็นรายการได้
- ใช้ autocomplete พร้อมชื่อไทย ชื่อสามัญ/ชื่อการค้า และชื่อวิทยาศาสตร์; ถ้าความมั่นใจในการจับคู่ต่ำ ให้ผู้ใช้เลือกจากตัวเลือกแทนการเดา
- ทุกผลลัพธ์เริ่มด้วยประโยคสั้น เช่น “คู่นี้อาจทำให้ระดับยาสูงขึ้น” แล้วแสดง “ทำไมจึงขึ้นคำเตือน”, “หลักฐานมาจากไหน”, “ควรทำอะไรต่อ”
- ใช้สีประกอบได้ แต่ต้องมีข้อความและไอคอนเพื่อไม่ให้สีเป็นช่องทางเดียวในการสื่อความเสี่ยง
- รองรับคำค้นไทยและชื่อสมุนไพรหลายแบบ รวมถึงคำสะกดต่างกัน แต่ยืนยันชนิดพืชก่อนแสดงข้อมูลความเสี่ยง
- เมื่อไม่มีข้อมูล ให้ช่วยบอกข้อมูลที่ต้องเติม เช่น ยี่ห้อ/สารสำคัญ ปริมาณ รูปแบบสารสกัด หรือส่วนของพืช
- ใบผลเลือดควรเก็บชื่อการตรวจ ค่า หน่วย และช่วงอ้างอิงจากห้องแล็บเดียวกัน เพราะช่วงอ้างอิงและหน่วยอาจต่างกัน [MedlinePlus](https://medlineplus.gov/lab-tests/how-to-understand-your-lab-results/)
- ใช้ภาษาไทยธรรมดาและมีปุ่ม “ดูรายละเอียดสำหรับบุคลากรสุขภาพ” แยกจากคำตอบหลัก

## ช่องว่างที่ต้องปิดก่อนทำคำแนะนำจริง

1. **สิทธิ์และช่องทางเข้าถึงข้อมูล:** ขออนุญาต Mahidol สำหรับข้อมูล PHARM/interaction และ Thai FCD หากนำไปทำผลิตภัณฑ์เชิงพาณิชย์; ตรวจว่า DTAM เปิดข้อมูลเป็นไฟล์/API และมีใบอนุญาตหรือไม่
2. **ขอบเขตปฏิกิริยารอบแรก:** เลือกยาที่พบบ่อยและกลุ่มเสี่ยงสูงร่วมกับสมุนไพรที่ใช้แพร่หลายในไทย ไม่เริ่มจากการพยายามครอบคลุมทุกคู่
3. **ผู้ทบทวนทางคลินิก:** ให้เภสัชกร/ผู้เชี่ยวชาญเภสัชพฤกษศาสตร์ทบทวนข้อความ ความรุนแรง และสิ่งที่ควรทำต่อ
4. **การระบุชนิดและผลิตภัณฑ์:** ทำชื่อพ้องและชื่อวิทยาศาสตร์สำหรับพืช และรับข้อมูลฉลาก/สารสกัด/ขนาดรับประทานเมื่อมี
5. **การดูแลข้อมูลสุขภาพ:** ระบุ consent, ระยะเก็บข้อมูล, การลบ/ดาวน์โหลดข้อมูล, การเข้ารหัส และไม่บันทึกผลเลือดหรือยาเกินจำเป็น
6. **Gut profile:** ตรวจ metadata, ประชากร, วิธีเก็บตัวอย่างและ sequencing, license, และข้อจำกัดการตีความของแต่ละ cohort ก่อนทำ personalized feature
7. **การแสดงผลเลือด:** ใช้ช่วงอ้างอิงจากรายงานผู้ใช้ ไม่ตีความผลเดี่ยวเป็นโรคหรือสั่งอาหารเสริมโดยอัตโนมัติ

## สรุปแนวทาง

เริ่มต้นด้วยตัวตรวจปฏิกิริยาที่อธิบายที่มาและระดับหลักฐานได้ ต่อด้วยข้อมูลโภชนาการอาหารไทยและการวางเมนูแบบพื้นฐาน ส่วนการแปลผลเลือดและการแนะนำจาก microbiome ควรเป็นระยะถัดไปหลังได้ผู้เชี่ยวชาญตรวจทานและจัดการสิทธิ์ข้อมูลแล้ว

สำหรับต้นแบบ hackathon ให้เตรียมข้อมูลเป็น **ตัวอย่างที่ตรวจแหล่งอ้างอิงได้** ก่อน ไม่ดึงทั้งฐานข้อมูลของหน่วยงานมาใส่ repo โดยยังไม่ยืนยันใบอนุญาต
