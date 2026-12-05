import {Entity,Column,Index,PrimaryGeneratedColumn} from 'typeorm';

@Index(['customerId', 'createdAt'])
@Index(['deviceId', 'createdAt'])
@Index(['resultCount', 'createdAt'])
@Index(['auditedAt', 'createdAt'])
@Index(['subCounty', 'propertyType', 'createdAt'])
@Entity()
export class CustomerSearchEntity{
  @PrimaryGeneratedColumn()
  id!:string;

  @Column({default:''})
  customerId!:string;

  @Column({type:'text',nullable:true})
  deviceId!:string | null;

  /** Funnel session this search belongs to, filled by the session service. */
  @Column({type:'text',nullable:true})
  sessionId!:string | null;

  @Column({default:''})
  query!:string;

  @Column({default:''})
  location!:string;

  @Column({default:0})
  radius!:number;

  @Column({default:''})
  propertyType!:string;

  @Column({default:'rent'})
  listingKind!:string;

  @Column({default:false})
  hasVideoTour!:boolean;

  @Column({default:''})
  filtersJson!:string;

  @Column({default:''})
  resultPropertyIdsJson!:string;

  @Column({default:0})
  resultCount!:number;

  @Column({default:0})
  minPrice!:number;

  @Column({default:0})
  maxPrice!:number;

  @Column({default:''})
  subCounty!:string;

  @Column({default:''})
  district!:string;

  /* ---- Score audit (written by the async audit job, never on the request path) ---- */

  /** Highest recommendation score any result for this search reached, 0-100. */
  @Column({type:'float',default:0})
  bestScore!:number;

  @Column({type:'float',default:0})
  medianScore!:number;

  /** Share of audited results that scored below the weak threshold. */
  @Column({type:'float',default:0})
  weakRatio!:number;

  /** 'hard' = nothing scored above the threshold, 'soft' = most results were weak. */
  @Column({type:'text',default:''})
  gapSeverity!:string;

  @Column({type:'text',default:''})
  scoreSamplesJson!:string;

  @Column({type:'int',default:0})
  auditedCandidates!:number;

  @Column({type:'timestamptz',nullable:true})
  auditedAt!:Date | null;

  @Column({default: new Date()})
  createdAt!:Date;
}
